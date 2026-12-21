import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import chokidar from 'chokidar';
import { spawn, execFile } from 'child_process';
import os from 'os';
import pty from 'node-pty';
import fsp from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
let WORKSPACE = process.env.WORKSPACE || path.join(ROOT, 'workspace');
const PORT = process.env.PORT || 8787;

await fsp.mkdir(WORKSPACE, { recursive: true });

// User-provided API keys — stored locally, injected into process env
const KEYS_FILE = path.join(ROOT, '.ultimate-harness-keys.json');
let apiKeys = {};
try { apiKeys = JSON.parse(await fsp.readFile(KEYS_FILE, 'utf8')); } catch {}
for (const [k, v] of Object.entries(apiKeys)) {
  if (process.env[k] === undefined) process.env[k] = v;
}
async function saveKeys() {
  try { await fsp.writeFile(KEYS_FILE, JSON.stringify(apiKeys, null, 2), { mode: 0o600 }); } catch {}
}
const KEY_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const app = express();
app.use(express.json({ limit: '20mb' }));

const IGNORE = new Set(['node_modules', '.git', 'dist', '.next', '.vite', 'coverage', '.ultimate-harness-keys.json']);

function safePath(rel) {
  const W = currentWs();
  const p = path.resolve(W, rel || '.');
  if (p !== W && !p.startsWith(W + path.sep)) throw new Error('path escapes workspace');
  return p;
}

async function listFiles(dir, base = dir, out = []) {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    if (IGNORE.has(e.name) || e.name.startsWith('.env')) continue;
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full);
    if (e.isDirectory()) { out.push({ path: rel, name: e.name, dir: true }); await listFiles(full, base, out); }
    else out.push({ path: rel, name: e.name, dir: false });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

app.get('/api/files', async (_req, res) => {
  try { res.json(await listFiles(currentWs())); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/file', async (req, res) => {
  try {
    const p = safePath(req.query.path);
    const stat = await fsp.stat(p);
    if (stat.size > 2_000_000) return res.status(413).json({ error: 'file too large' });
    res.json({ path: req.query.path, content: await fsp.readFile(p, 'utf8') });
  } catch (e) { res.status(404).json({ error: e.message }); }
});

app.put('/api/file', async (req, res) => {
  try {
    const p = safePath(req.body.path);
    const content = req.body.content ?? '';
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, content, 'utf8');
    // remember user writes so the review tracker ignores them
    const rel = path.relative(currentWs(), p);
    if (rel && !rel.startsWith('..')) userWrites.set(rel, content);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/file', async (req, res) => {
  try { await fsp.rm(safePath(req.query.path), { recursive: true, force: true }); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/mkdir', async (req, res) => {
  try {
    const p = safePath(req.body.path);
    if (p === currentWs()) throw new Error('cannot create workspace root');
    await fsp.mkdir(p, { recursive: true });
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/rename', async (req, res) => {
  try {
    const { from, to } = req.body || {};
    if (!from || !to) return res.status(400).json({ error: 'from and to required' });
    const fp = safePath(from);
    const tp = safePath(to);
    if (fp === currentWs() || tp === currentWs()) throw new Error('cannot rename workspace root');
    await fsp.mkdir(path.dirname(tp), { recursive: true });
    await fsp.rename(fp, tp);
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Directory browser for workspace picker
app.get('/api/fs-list', async (req, res) => {
  try {
    const dir = path.resolve(req.query.path || process.env.HOME || '/');
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    res.json({
      path: dir,
      parent: path.dirname(dir) === dir ? null : path.dirname(dir),
      dirs: entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
        .map((e) => e.name).sort(),
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Content search
app.get('/api/search', async (req, res) => {
  const q = String(req.query.q || '');
  if (!q) return res.json([]);
  const W = currentWs();
  const results = [];
  const lower = q.toLowerCase();
  async function walk(dir) {
    if (results.length >= 100) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (results.length >= 100) return;
      if (IGNORE.has(e.name) || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { await walk(full); continue; }
      try {
        const st = await fsp.stat(full);
        if (st.size > 500_000) continue;
        const text = await fsp.readFile(full, 'utf8');
        const lines = text.split('\n');
        for (let i = 0; i < lines.length && results.length < 100; i++) {
          if (lines[i].toLowerCase().includes(lower)) {
            results.push({ path: path.relative(W, full), line: i + 1, text: lines[i].trim().slice(0, 200) });
          }
        }
      } catch { /* binary etc */ }
    }
  }
  await walk(W);
  res.json(results);
});

// Git status
app.get('/api/git', (_req, res) => {
  execFile('git', ['-C', currentWs(), 'rev-parse', '--abbrev-ref', 'HEAD'], (e1, stdout) => {
    if (e1) return res.json({ git: false });
    execFile('git', ['-C', currentWs(), 'status', '--porcelain'], (e2, out) => {
      const changed = e2 ? 0 : out.split('\n').filter(Boolean).length;
      res.json({ git: true, branch: stdout.trim(), changed });
    });
  });
});

// Git changed files
app.get('/api/git/files', (_req, res) => {
  execFile('git', ['-C', currentWs(), 'status', '--porcelain'], (e, stdout) => {
    if (e) return res.json({ git: false, files: [] });
    const files = stdout.split('\n').filter(Boolean).map((line) => {
      let p = line.slice(3);
      if (p.includes(' -> ')) p = p.split(' -> ').pop();
      const code = (line[0] + line[1]).trim() || '?';
      return { path: p.replace(/^"|"$/g, ''), status: code === '??' ? '?' : code };
    });
    res.json({ git: true, files });
  });
});

// Git diff for one file (tracked vs HEAD; untracked shown as all-added)
app.get('/api/git/diff', (req, res) => {
  const rel = String(req.query.path || '');
  const W = currentWs();
  const p = path.resolve(W, rel);
  if (!rel || (p !== W && !p.startsWith(W + path.sep))) {
    return res.status(400).json({ error: 'bad path' });
  }
  execFile('git', ['-C', currentWs(), 'diff', 'HEAD', '--', rel], (e1, out1) => {
    if (out1 && out1.trim()) return res.json({ diff: out1 });
    execFile('git', ['diff', '--no-index', '--', '/dev/null', p], (_e2, out2) => {
      res.json({ diff: out2 || '(no differences)' });
    });
  });
});

// Git commit all changes
app.post('/api/git/commit', (req, res) => {
  const msg = String(req.body?.message || '').trim();
  if (!msg) return res.status(400).json({ error: 'commit message required' });
  execFile('git', ['-C', currentWs(), 'add', '-A'], (e1) => {
    if (e1) return res.status(500).json({ error: e1.message });
    execFile('git', ['-C', currentWs(), 'commit', '-m', msg], (e2, so, se) => {
      if (e2 && !so.trim()) return res.status(500).json({ error: (se || e2.message).trim() });
      res.json({ ok: true, output: (so + se).trim() });
    });
  });
});

// ---- API keys ----
app.get('/api/keys', (_req, res) => {
  res.json(Object.entries(apiKeys).map(([name, value]) => ({
    name,
    masked: value.length <= 4 ? '••••' : `••••${value.slice(-4)}`,
  })));
});

app.post('/api/keys', async (req, res) => {
  const { name, value } = req.body || {};
  const n = String(name || '').trim();
  if (!KEY_NAME_RE.test(n)) return res.status(400).json({ error: 'name must be env-style, e.g. OPENAI_API_KEY' });
  if (typeof value !== 'string' || !value.trim()) return res.status(400).json({ error: 'value required' });
  apiKeys[n] = value.trim();
  process.env[n] = apiKeys[n];
  await saveKeys();
  res.json({ ok: true });
});

app.delete('/api/keys/:name', async (req, res) => {
  const n = String(req.params.name || '');
  if (!(n in apiKeys)) return res.status(404).json({ error: 'not found' });
  delete apiKeys[n];
  delete process.env[n];
  await saveKeys();
  res.json({ ok: true });
});

app.post('/api/agent/restart', async (_req, res) => {
  try { await acp.restart(); res.json({ ok: true }); }
  catch (e) { res.status(500).json({ error: String(e?.message || e) }); }
});

// ---- HTTP + WS server ----
const server = createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}

// ---- Chat sessions (backed by devin's persisted ACP sessions) ----
// chat: { key:`s-${sessionId}`, sessionId, title, updatedAt, unloaded }
const chats = new Map();
let activeChatKey = null;
const TOMBSTONE_FILE = path.join(ROOT, '.devin-ide-tombstones.json');
let tombstones = new Set();
try { tombstones = new Set(JSON.parse(await fsp.readFile(TOMBSTONE_FILE, 'utf8'))); } catch {}

async function saveTombstones() {
  try { await fsp.writeFile(TOMBSTONE_FILE, JSON.stringify([...tombstones])); } catch {}
}

// ---- Per-chat workspaces ----
// Each chat gets its own directory under ROOT/chats/ (or a custom dir).
// The "workspace" for all file APIs, git, search, watcher, terminal and
// agent cwd is whichever chat is active.
const CHATS_DIR = path.join(ROOT, 'chats');
const CHAT_STORE = path.join(ROOT, '.ide-chats.json');

function slug(s) { return String(s).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || 'chat'; }
function chatDir(chat) {
  if (chat.dir) return chat.dir;
  return path.join(CHATS_DIR, slug(chat.sessionId || chat.key));
}
function currentWs() {
  const c = activeChatKey ? chats.get(activeChatKey) : null;
  const d = c ? chatDir(c) : WORKSPACE;
  fsp.mkdir(d, { recursive: true }).catch(() => {});
  return d;
}

// persist chat -> dir mapping so restarts restore each chat's tree
async function saveChatStore() {
  try {
    await fsp.writeFile(CHAT_STORE, JSON.stringify(
      [...chats.values()].map((c) => ({
        key: c.key, sessionId: c.sessionId, title: c.title,
        updatedAt: c.updatedAt, dir: chatDir(c),
      })), null, 1));
  } catch {}
}
try {
  const stored = JSON.parse(await fsp.readFile(CHAT_STORE, 'utf8'));
  for (const s of stored) {
    if (!s.sessionId || tombstones.has(s.sessionId)) continue;
    const chat = { key: s.key || `s-${s.sessionId}`, sessionId: s.sessionId, title: s.title || '', updatedAt: s.updatedAt || Date.now(), unloaded: true, dir: s.dir };
    chats.set(chat.key, chat);
    if (!activeChatKey) { activeChatKey = chat.key; acp.sessionId = chat.sessionId; }
  }
} catch {}

let watchedDir = null;
function syncWorkspace() {
  const d = currentWs();
  if (d !== watchedDir) {
    watchedDir = d;
    userEdits.clear();
    reviewedFiles.clear();
    lastContent.clear();
    pendingReviews.clear();
    userWrites.clear();
    startWatcher(d);
    broadcast({ type: 'workspace-changed', path: d });
  }
}

function chatList() {
  return [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function chatListMsg() {
  return {
    type: 'chat-list',
    active: activeChatKey,
    workspace: currentWs(),
    chats: chatList().map((c) => ({ key: c.key, title: c.title || 'New chat', updatedAt: c.updatedAt })),
  };
}

function broadcastChats() {
  saveChatStore();
  syncWorkspace();
  broadcast(chatListMsg());
}

function registerChat(sessionId, title, updatedAt) {
  const key = `s-${sessionId}`;
  if (chats.has(key) || tombstones.has(sessionId)) return chats.get(key);
  const chat = { key, sessionId, title: title || '', updatedAt: updatedAt || Date.now(), unloaded: true };
  chats.set(key, chat);
  return chat;
}

// Pull Devin's own session list — refreshes titles for legacy workspace chats.
// Per-chat workspaces are tracked in .ide-chats.json (chatStore) instead.
async function syncFromAgent() {
  if (!acp.proc) return;
  try {
    const res = await acp.request('session/list', { cwd: WORKSPACE });
    for (const s of res?.sessions ?? []) {
      if (s.cwd !== WORKSPACE) continue;
      if (s._meta?.['cognition.ai/hasUserMessages'] === false) continue;
      const chat = registerChat(s.sessionId, s.title, Date.parse(s.updatedAt) || Date.now());
      if (chat && !chat.dir) chat.dir = WORKSPACE; // legacy chats keep the shared tree
    }
    broadcastChats();
  } catch { /* session/list unsupported */ }
}

async function loadChat(chat) {
  if (!chat.unloaded) { acp.sessionId = chat.sessionId; return; }
  acp.sessionId = chat.sessionId;
  acp.loadingSid = chat.sessionId;
  try {
    await acp.request('session/load', { sessionId: chat.sessionId, cwd: chatDir(chat), mcpServers: [] });
    chat.unloaded = false;
  } finally {
    // replay events may trail the response briefly
    setTimeout(() => { if (acp.loadingSid === chat.sessionId) acp.loadingSid = null; }, 2000);
  }
}

async function newChat() {
  if (!acp.proc) acp.start();
  await acp.ready;
  // each chat gets its own workspace directory
  const dir = path.join(CHATS_DIR, slug(randomUUID()));
  await fsp.mkdir(dir, { recursive: true });
  const res = await acp.request('session/new', { cwd: dir, mcpServers: [] });
  const chat = registerChat(res.sessionId, '', Date.now());
  chat.dir = dir;
  chat.unloaded = false;
  chats.delete(chat.key);
  chats.set(chat.key, chat); // refresh order
  activeChatKey = chat.key;
  acp.sessionId = chat.sessionId;
  broadcastChats();
  return chat;
}

async function ensureChat() {
  if (activeChatKey) {
    const c = chats.get(activeChatKey);
    if (c) { await loadChat(c); return c; }
  }
  return newChat();
}

function deleteChat(key) {
  const c = chats.get(key);
  if (!c) return;
  chats.delete(key);
  tombstones.add(c.sessionId);
  saveTombstones();
  acp.notify('session/close', { sessionId: c.sessionId, _meta: { 'cognition.ai/force': true } });
  if (activeChatKey === key) {
    const next = chatList()[0];
    activeChatKey = next?.key ?? null;
    acp.sessionId = next?.sessionId ?? null;
  }
  broadcastChats();
}

// ---- User edits made in the IDE (injected as context / watch mode) ----
const userEdits = new Map(); // path -> content
const MAX_EDIT_CTX = 12000;
// last content snapshot the agent has already seen, per path — used to send
// only real diffs to watch mode instead of re-reviewing whole files
const reviewedFiles = new Map();
const MAX_SNAPSHOT = 60_000;
const snap = (c) => (c.length > MAX_SNAPSHOT ? c.slice(0, MAX_SNAPSHOT) : c);

function drainEdits() {
  if (userEdits.size === 0) return null;
  const blocks = [...userEdits.entries()].map(([p, c]) => {
    const truncated = c.length > MAX_EDIT_CTX ? c.slice(0, MAX_EDIT_CTX) + '\n…(truncated)' : c;
    return `--- ${p} ---\n\`\`\`\n${truncated}\n\`\`\``;
  });
  const count = blocks.length;
  for (const [p, c] of userEdits) reviewedFiles.set(p, snap(c));
  userEdits.clear();
  return { count, ctx: `[The user edited ${count} file(s) in the IDE. These are the current editor contents (may include unsaved changes):]\n\n${blocks.join('\n\n')}` };
}

const MENTION_RE = /@([A-Za-z0-9_][\w./-]*)/g;
const MAX_MENTION_FILES = 8;
const MAX_MENTION_SIZE = 100_000;
const MAX_MENTION_CTX = 20_000;

async function expandMentions(text) {
  const seen = new Set();
  const blocks = [];
  for (const m of String(text).matchAll(MENTION_RE)) {
    const rel = m[1];
    if (seen.has(rel) || blocks.length >= MAX_MENTION_FILES) continue;
    seen.add(rel);
    try {
      const p = safePath(rel);
      const st = await fsp.stat(p);
      if (!st.isFile() || st.size > MAX_MENTION_SIZE) continue;
      let content = await fsp.readFile(p, 'utf8');
      if (content.length > MAX_MENTION_CTX) content = content.slice(0, MAX_MENTION_CTX) + '\n…(truncated)';
      blocks.push(`--- ${rel} ---\n\`\`\`\n${content}\n\`\`\``);
    } catch { /* not a file */ }
  }
  return blocks;
}

async function buildPrompt(userText) {
  const d = drainEdits();
  const mentions = await expandMentions(userText);
  let out = d ? `${d.ctx}\n\n[User request]\n${userText}` : userText;
  if (mentions.length) out += `\n\n[Files attached via @mention — current contents:]\n${mentions.join('\n\n')}`;
  return out;
}

// ---- Watch mode: proactively review IDE edits ----
let watchEnabled = true;
let watchTimer = null;
let lastWatchAt = 0;
const WATCH_DEBOUNCE = 5000;    // wait for user to stop editing
const MIN_WATCH_INTERVAL = 10000; // don't fire more often than this

function scheduleWatch() {
  if (!watchEnabled) return;
  clearTimeout(watchTimer);
  watchTimer = setTimeout(fireWatch, WATCH_DEBOUNCE);
}

// Real unified diff via `git diff --no-index` (handles multi-region edits,
// appends, moves — unlike a naive prefix/suffix trim).
async function gitDiff(prev, curr) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'uh-diff-'));
  try {
    const a = path.join(dir, 'a.txt');
    const b = path.join(dir, 'b.txt');
    await fsp.writeFile(a, prev);
    await fsp.writeFile(b, curr);
    const out = await new Promise((resolve) => {
      execFile('git', ['diff', '--no-index', '-U3', '--no-color', '--', a, b], { maxBuffer: 4 * 1024 * 1024 }, (e, stdout) => {
        resolve(stdout || ''); // exit 1 just means "differences found"
      });
    });
    const lines = out.split('\n');
    const hunk = lines.findIndex((l) => l.startsWith('@@'));
    if (hunk < 0) return '';
    const body = lines.slice(hunk);
    if (body.length > 500) return body.slice(0, 500).join('\n') + '\n…(diff truncated)';
    return body.join('\n');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function fireWatch() {
  if (userEdits.size === 0) return;
  if (acp.busy) { watchTimer = setTimeout(fireWatch, 5000); return; }
  const wait = MIN_WATCH_INTERVAL - (Date.now() - lastWatchAt);
  if (wait > 0) { watchTimer = setTimeout(fireWatch, wait); return; }

  // Only review files that actually changed since the agent last saw them,
  // and only the changed regions — never resend unchanged code.
  const blocks = [];
  for (const [p, c] of userEdits) {
    const cur = snap(c);
    const prev = reviewedFiles.get(p);
    reviewedFiles.set(p, cur);
    if (prev === cur) continue;                    // identical to last review — skip
    if (prev === undefined) {                      // first time seeing this file
      blocks.push(`--- ${p} (new/updated file) ---\n\`\`\`\n${cur.slice(0, MAX_EDIT_CTX)}\n\`\`\``);
      continue;
    }
    const d = await gitDiff(prev, cur).catch(() => '');
    if (!d) continue;
    blocks.push(`--- ${p} ---\n\`\`\`diff\n${d}\n\`\`\``);
  }
  userEdits.clear();
  if (!blocks.length) return;
  lastWatchAt = Date.now();
  broadcast({ type: 'chat-status', status: 'running' });
  await acp.prompt(`[System] The user edited ${blocks.length} file(s) in the IDE. Below are ONLY the changed regions (unified-diff style with a little context). Review just these changes — flag bugs, suggest improvements, or note anything worth their attention. Keep it short; don't make changes unless clearly needed. Do NOT comment on unchanged code.\n\n${blocks.join('\n\n')}`);
}

// ---- ACP agent (persistent devin acp process, one session) ----
const acp = {
  proc: null,
  buf: '',
  nextId: 1,
  pending: new Map(),
  sessionId: null,
  loadingSid: null,
  busy: false,

  start() {
    if (this.proc) return;
    this.proc = spawn('devin', ['acp'], { cwd: WORKSPACE, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc.stdout.on('data', (d) => this.onData(d));
    this.proc.stderr.on('data', () => {});
    this.proc.on('exit', () => {
      this.proc = null;
      this.sessionId = null;
      this.loadingSid = null;
      chats.clear();
      activeChatKey = null;
      for (const [, p] of this.pending) p.reject(new Error('devin acp exited'));
      this.pending.clear();
      broadcast({ type: 'chat-status', status: 'error', error: 'Devin agent process exited' });
      broadcast({ type: 'chat-done' });
    });
    this.ready = this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'devin-ide', version: '0.1.0' },
    }).catch((e) => broadcast({ type: 'chat-error', error: String(e) }));
  },

  async restart() {
    const p = this.proc;
    if (p) {
      p.removeAllListeners('exit');
      p.kill('SIGTERM');
      setTimeout(() => { try { p.kill('SIGKILL'); } catch {} }, 3000).unref();
    }
    this.proc = null;
    this.sessionId = null;
    this.loadingSid = null;
    this.busy = false;
    for (const [, pend] of this.pending) pend.reject(new Error('agent restarting'));
    this.pending.clear();
    this.start();
    await this.ready;
    await syncFromAgent();
  },

  onData(d) {
    this.buf += d.toString();
    let idx;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this.onMessage(msg);
    }
  },

  onMessage(msg) {
    // Response to our request
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else resolve(msg.result);
      return;
    }
    // Request from agent (e.g. permission)
    if (msg.id !== undefined && msg.method) {
      this.handleAgentRequest(msg);
      return;
    }
    // Notification
    if (msg.method === 'session/update') {
      const { sessionId, update } = msg.params || {};
      if (sessionId === this.sessionId) {
        broadcast({ type: 'acp-event', event: update, replay: sessionId === this.loadingSid });
      }
    }
  },

  handleAgentRequest(msg) {
    if (msg.method === 'session/request_permission') {
      const opts = msg.params?.options || [];
      const pick =
        opts.find((o) => /allow.*always|always.*allow/i.test(o.kind || o.name || '')) ||
        opts.find((o) => /allow/i.test(o.kind || o.name || '')) ||
        opts[0];
      this.respond(msg.id, { outcome: { outcome: 'selected', optionId: pick?.optionId ?? opts[0]?.optionId } });
    } else {
      // fs/terminal/other client requests we didn't advertise: cancel politely
      this.respondError(msg.id, -32601, 'not supported by devin-ide');
    }
  },

  respond(id, result) {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  },
  respondError(id, code, message) {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\n');
  },

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout: ' + method)); } }, 120000);
    });
  },

  notify(method, params) {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  },

  async ensureSession() {
    if (!this.proc) this.start();
    if (this.sessionId) return this.sessionId;
    // wait for initialize to settle
    await new Promise((r) => setTimeout(r, 500));
    const res = await this.request('session/new', { cwd: currentWs(), mcpServers: [] });
    this.sessionId = res.sessionId;
    return this.sessionId;
  },

  async setMode(mode) {
    if (!this.sessionId) return;
    try { await this.request('session/set_mode', { sessionId: this.sessionId, modeId: mode }); }
    catch {
      try { await this.request('session/set_config_option', { sessionId: this.sessionId, configId: 'mode', value: mode }); }
      catch { /* unsupported */ }
    }
  },

  async prompt(content) {
    await ensureChat();
    const sid = await this.ensureSession();
    this.busy = true;
    broadcast({ type: 'chat-status', status: 'running' });
    try {
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      const res = await this.request('session/prompt', {
        sessionId: sid,
        prompt: blocks,
      });
      broadcast({ type: 'chat-done', stopReason: res?.stopReason });
    } catch (e) {
      broadcast({ type: 'chat-error', error: e.message });
      broadcast({ type: 'chat-done' });
    } finally {
      this.busy = false;
      broadcast({ type: 'chat-status', status: 'idle' });
    }
  },

  reset() {
    const sid = this.sessionId;
    this.sessionId = null;
    if (sid) this.notify('session/close', { sessionId: sid, _meta: { 'cognition.ai/force': true } });
  },
};

// ---- Terminal sessions (real PTY) ----
const terminals = new Map();
let termId = 0;

function createTerminal(ws) {
  const id = `t${++termId}`;
  const shell = process.env.SHELL || '/bin/bash';
  const term = pty.spawn(shell, [], {
    name: 'xterm-256color', cwd: currentWs(), cols: 120, rows: 30,
    env: { ...process.env, TERM: 'xterm-256color' },
  });
  terminals.set(id, term);
  term.onData((d) => ws.send(JSON.stringify({ type: 'term-out', id, data: d })));
  term.onExit(() => ws.send(JSON.stringify({ type: 'term-exit', id })));
  return id;
}

wss.on('connection', (ws) => {
  // send current state immediately — broadcasts only happen on change
  ws.send(JSON.stringify(chatListMsg()));
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'chat') {
      if (acp.busy) { ws.send(JSON.stringify({ type: 'chat-error', error: 'Devin is still working on the previous message' })); return; }
      clearTimeout(watchTimer);
      try {
        const chat = await ensureChat();
        if (msg.mode) await acp.setMode(msg.mode).catch(() => {});
        if (!chat.title) {
          chat.title = String(msg.prompt).slice(0, 60);
          chat.updatedAt = Date.now();
          broadcastChats();
        }
        const images = (Array.isArray(msg.images) ? msg.images : [])
          .filter((im) => im && /^image\//.test(im.mimeType || '') && typeof im.data === 'string' && im.data.length < 8_000_000)
          .slice(0, 4)
          .map((im) => ({ type: 'image', data: im.data, mimeType: im.mimeType }));
        const blocks = [{ type: 'text', text: await buildPrompt(msg.prompt) }, ...images];
        await acp.prompt(blocks);
      } catch (e) {
        ws.send(JSON.stringify({ type: 'chat-error', error: String(e?.message || e) }));
      }
    } else if (msg.type === 'chat-new') {
      newChat().catch((e) => ws.send(JSON.stringify({ type: 'chat-error', error: String(e?.message || e) })));
    } else if (msg.type === 'chat-switch') {
      const c = chats.get(msg.key);
      if (c) {
        activeChatKey = c.key;
        acp.sessionId = c.sessionId;
        broadcastChats();
        loadChat(c).then(broadcastChats).catch((e) => ws.send(JSON.stringify({ type: 'chat-error', error: String(e?.message || e) })));
      }
    } else if (msg.type === 'chat-delete') {
      deleteChat(msg.key);
    } else if (msg.type === 'chat-rename') {
      const c = chats.get(msg.key);
      const t = String(msg.title || '').trim().slice(0, 80);
      if (c && t) { c.title = t; broadcastChats(); }
    } else if (msg.type === 'chat-list-request') {
      ws.send(JSON.stringify(chatListMsg()));
    } else if (msg.type === 'user-edit') {
      const p = String(msg.path || '');
      if (p && typeof msg.content === 'string') { userEdits.set(p, msg.content); scheduleWatch(); }
    } else if (msg.type === 'watch') {
      watchEnabled = !!msg.enabled;
      if (!watchEnabled) clearTimeout(watchTimer);
      ws.send(JSON.stringify({ type: 'watch-state', enabled: watchEnabled }));
    } else if (msg.type === 'chat-clear') {
      if (activeChatKey) deleteChat(activeChatKey);
    } else if (msg.type === 'term-create') {
      const id = createTerminal(ws);
      ws.send(JSON.stringify({ type: 'term-created', id, reqId: msg.reqId }));
    } else if (msg.type === 'term-in') {
      terminals.get(msg.id)?.write(msg.data);
    } else if (msg.type === 'term-resize') {
      try { terminals.get(msg.id)?.resize(msg.cols, msg.rows); } catch {}
    } else if (msg.type === 'term-kill') {
      terminals.get(msg.id)?.kill();
      terminals.delete(msg.id);
    }
  });
  ws.on('close', () => {
    for (const [id, t] of terminals) { try { t.kill(); } catch {} terminals.delete(id); }
  });
});

// ---- Workspace switching (applies to the active chat, or global fallback) ----
app.post('/api/workspace', async (req, res) => {
  const dir = path.resolve(String(req.body.path || ''));
  try {
    const st = await fsp.stat(dir);
    if (!st.isDirectory()) throw new Error('not a directory');
  } catch (e) { return res.status(400).json({ error: e.message }); }
  userEdits.clear();
  reviewedFiles.clear();
  lastContent.clear();
  pendingReviews.clear();
  userWrites.clear();
  const c = activeChatKey ? chats.get(activeChatKey) : null;
  if (c) {
    c.dir = dir; // custom workspace for this chat
    saveChatStore();
  } else {
    WORKSPACE = dir;
    chats.clear();
    activeChatKey = null;
    acp.reset(); // new session on next prompt
  }
  for (const [id, t] of terminals) { try { t.kill(); } catch {} terminals.delete(id); }
  syncWorkspace();
  res.json({ ok: true, path: dir });
});
app.get('/api/workspace', (_req, res) => res.json({ path: currentWs() }));

// ---- File watcher ----
let gitTimer = null;

// Review tracking: snapshot file contents so disk changes (agent/terminal)
// can be reviewed and reverted. User saves via /api/file are excluded.
const lastContent = new Map();    // rel path -> last seen content
const pendingReviews = new Map(); // rel path -> { path, before, after }
const userWrites = new Map();     // rel path -> content written via /api/file
const reviewTimers = new Map();
const MAX_REVIEW_SIZE = 200_000;

function reviewsMsg() {
  return { reviews: [...pendingReviews.values()] };
}
function broadcastReviews() {
  broadcast({ type: 'reviews-changed', count: pendingReviews.size });
}

async function trackReview(absPath) {
  const rel = path.relative(currentWs(), absPath);
  if (!rel || rel.startsWith('..')) return;
  try {
    const st = await fsp.stat(absPath);
    if (!st.isFile() || st.size > MAX_REVIEW_SIZE) return;
    const content = await fsp.readFile(absPath, 'utf8');
    if (content.includes('\0')) return; // binary
    // content matches a user save → not an external change
    if (userWrites.get(rel) === content) { userWrites.delete(rel); lastContent.set(rel, content); return; }
    const prev = lastContent.get(rel);
    lastContent.set(rel, content);
    if (prev !== undefined && prev === content) return; // no real change
    const pend = pendingReviews.get(rel);
    // prev undefined → file didn't exist at baseline scan → treat as new (empty before)
    pendingReviews.set(rel, { path: rel, before: pend ? pend.before : (prev ?? ''), after: content });
    broadcastReviews();
  } catch { /* deleted or unreadable */ }
}

// Snapshot every existing file once so the FIRST external change already
// has a "before" to diff against (otherwise reviews only appear from the
// second change onward).
async function snapshotWorkspace(dir) {
  const stack = [dir];
  let n = 0;
  while (stack.length && n < 3000) {
    const d = stack.pop();
    let ents;
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (IGNORE.has(e.name) || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { stack.push(p); continue; }
      if (!e.isFile()) continue;
      n++;
      try {
        const st = await fsp.stat(p);
        if (st.size > MAX_REVIEW_SIZE) continue;
        const c = await fsp.readFile(p, 'utf8');
        if (c.includes('\0')) continue;
        lastContent.set(path.relative(dir, p), c);
      } catch { /* unreadable */ }
    }
  }
}

function startWatcher(dir) {
  watcher?.close();
  watcher = chokidar.watch(dir, {
    ignoreInitial: true,
    ignored: (p) => IGNORE.has(path.basename(p)) || p.includes(`${path.sep}.git${path.sep}`),
  });
  watcher.on('all', (_ev, p) => {
    const rel = path.relative(dir, p);
    broadcast({ type: 'file-changed', path: rel });
    clearTimeout(gitTimer);
    gitTimer = setTimeout(() => broadcast({ type: 'git-changed' }), 800);
    clearTimeout(reviewTimers.get(p));
    reviewTimers.set(p, setTimeout(() => { reviewTimers.delete(p); trackReview(p); }, 300));
  });
  void snapshotWorkspace(dir);
}
let watcher = null;
syncWorkspace();

// ---- Review endpoints ----
app.get('/api/reviews', (_req, res) => res.json(reviewsMsg()));
app.post('/api/reviews/keep', (req, res) => {
  pendingReviews.delete(String(req.body.path || ''));
  broadcastReviews();
  res.json({ ok: true, ...reviewsMsg() });
});
app.post('/api/reviews/discard', async (req, res) => {
  const rel = String(req.body.path || '');
  const r = pendingReviews.get(rel);
  if (r) {
    try {
      const p = safePath(rel);
      // mark so the watcher doesn't re-register this write as a new review
      lastContent.set(rel, r.before);
      userWrites.set(rel, r.before);
      await fsp.writeFile(p, r.before, 'utf8');
    } catch (e) { return res.status(500).json({ error: e.message }); }
  }
  pendingReviews.delete(rel);
  broadcastReviews();
  res.json({ ok: true, ...reviewsMsg() });
});

// Pre-start agent so first message is fast, then sync persisted sessions
acp.start();
acp.ready.then(syncFromAgent).catch(() => {});

server.listen(PORT, () => {
  console.log(`API+WS on http://localhost:${PORT}  workspace: ${currentWs()}`);
});
