import { useEffect, useRef, useState } from 'react';
import { subscribeWS } from '../socket';
import type { ReactNode } from 'react';
import type { FileEntry } from './types';

interface GitInfo { git: boolean; branch?: string; changed?: number }
interface SearchHit { path: string; line: number; text: string }
interface TreeNode { name: string; path: string; dir: boolean; children: TreeNode[] }
interface Creating { kind: 'file' | 'dir'; dir: string }

// File-type badge: [label, color] per extension (GitHub linguist-ish palette)
const FILE_META: Record<string, [string, string]> = {
  ts: ['TS', '#3178c6'], tsx: ['TS', '#3178c6'], js: ['JS', '#f1e05a'], jsx: ['JS', '#f1e05a'],
  mjs: ['JS', '#f1e05a'], cjs: ['JS', '#f1e05a'], json: ['{}', '#cbcb41'],
  py: ['Py', '#3572a5'], rb: ['Rb', '#cc342d'], go: ['Go', '#00add8'], rs: ['Rs', '#dea584'],
  css: ['#', '#563d7c'], scss: ['#', '#c6538c'], html: ['<>', '#e34c26'], vue: ['V', '#41b883'],
  svelte: ['S', '#ff3e00'], md: ['M↓', '#519aba'], mdx: ['M↓', '#519aba'],
  yml: ['Y', '#cb171e'], yaml: ['Y', '#cb171e'], toml: ['T', '#9c4221'],
  sh: ['$_', '#89e051'], bash: ['$_', '#89e051'], zsh: ['$_', '#89e051'],
  sql: ['S', '#e38c00'], graphql: ['G', '#e535ab'], prisma: ['P', '#2d3748'],
  java: ['J', '#b07219'], kt: ['K', '#a97bff'], swift: ['S', '#f05138'], c: ['C', '#555'],
  cpp: ['C+', '#f34b7d'], h: ['H', '#555'], cs: ['C#', '#178600'], php: ['php', '#4f5d95'],
  lua: ['L', '#000080'], zig: ['Z', '#ec915c'], txt: ['T', '#8b949e'], env: ['⚙', '#d29922'],
};

function fileMeta(name: string): [string, string] {
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  return FILE_META[ext] ?? ['·', '#8b949e'];
}

function FileBadge({ name }: { name: string }) {
  const [label, color] = fileMeta(name);
  return <span className="fi" style={{ color }}>{label}</span>;
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());

function buildTree(entries: FileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const byPath = new Map<string, TreeNode>();
  for (const f of entries) {
    const parts = f.path.split('/');
    let children = root;
    let prefix = '';
    for (let i = 0; i < parts.length; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      const last = i === parts.length - 1;
      let node = byPath.get(prefix);
      if (!node) {
        node = { name: parts[i], path: prefix, dir: last ? !!f.dir : true, children: [] };
        byPath.set(prefix, node);
        children.push(node);
      }
      children = node.children;
    }
  }
  const sortNodes = (ns: TreeNode[]) => {
    ns.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    ns.forEach((n) => sortNodes(n.children));
  };
  sortNodes(root);
  return root;
}

// Inline text input with its own local state — immune to parent re-renders
// freezing the typed value.
function NameInput({ initial = '', placeholder, onSubmit, onCancel }: {
  initial?: string;
  placeholder?: string;
  onSubmit: (v: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  return (
    <input
      ref={ref}
      className="tree-input"
      placeholder={placeholder}
      value={v}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onSubmit(v)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onSubmit(v);
        if (e.key === 'Escape') onCancel();
      }}
    />
  );
}

export default function FileTree({ onOpen, workspace, fill, width, onCollapse }: { onOpen: (p: string, line?: number) => void; workspace: string; fill?: boolean; width?: number; onCollapse?: () => void }) {
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [git, setGit] = useState<GitInfo>({ git: false });
  const [view, setView] = useState<'files' | 'git'>('files');
  const [gitFiles, setGitFiles] = useState<{ path: string; status: string }[]>([]);
  const [diff, setDiff] = useState<{ path: string; diff: string } | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = () => fetch('/api/files').then((r) => r.json()).then(setEntries).catch(() => {});
  const loadGit = () => fetch('/api/git').then((r) => r.json()).then(setGit).catch(() => {});
  const loadGitFiles = () => fetch('/api/git/files').then((r) => r.json()).then((j) => setGitFiles((j.files ?? []).filter((f: any) => !f.path.endsWith('/')))).catch(() => {});

  useEffect(() => { load(); loadGit(); }, [workspace]);

  // refresh changed-files list while git view is open
  useEffect(() => {
    if (view !== 'git') return;
    loadGitFiles();
    const t = setInterval(loadGitFiles, 8000);
    return () => clearInterval(t);
  }, [view, workspace]);

  const openDiff = (p: string) => {
    fetch(`/api/git/diff?path=${encodeURIComponent(p)}`).then((r) => r.json())
      .then((j) => setDiff({ path: p, diff: j.diff ?? '' })).catch(() => {});
  };

  const commit = async () => {
    const msg = commitMsg.trim();
    if (!msg || committing) return;
    setCommitting(true);
    try {
      const r = await fetch('/api/git/commit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg }),
      });
      const j = await r.json();
      if (j.ok) { setCommitMsg(''); load(); loadGit(); loadGitFiles(); }
      else setError(j.error || 'commit failed');
    } finally { setCommitting(false); }
  };

  useEffect(() => subscribeWS((msg) => {
    if (msg.type === 'file-changed') load();
    if (msg.type === 'git-changed' || msg.type === 'workspace-changed') { load(); loadGit(); }
  }), [workspace]);

  // content search (debounced)
  useEffect(() => {
    clearTimeout(debounce.current);
    if (!query.trim()) { setHits([]); return; }
    debounce.current = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(query)}`).then((r) => r.json()).then(setHits).catch(() => {});
    }, 300);
    return () => clearTimeout(debounce.current);
  }, [query]);

  const showError = (e: unknown) => setError(String((e as Error)?.message || e));

  const create = async (raw: string) => {
    const name = raw.trim().replace(/^\/+|\/+$/g, '');
    if (!name || !creating) { setCreating(null); return; }
    const full = creating.dir ? `${creating.dir}/${name}` : name;
    setError('');
    try {
      if (creating.kind === 'file') {
        const r = await fetch('/api/file', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: full, content: '' }),
        });
        const j = await r.json();
        if (j.error) throw new Error(j.error);
        onOpen(full);
      } else {
        const j = await post('/api/mkdir', { path: full });
        if (j.error) throw new Error(j.error);
      }
      setCreating(null); load(); loadGit();
    } catch (e) { showError(e); }
  };

  const submitRename = async (raw: string) => {
    const from = renaming;
    const name = raw.trim();
    setRenaming(null);
    if (!from || !name) return;
    const dir = from.includes('/') ? from.slice(0, from.lastIndexOf('/') + 1) : '';
    const to = dir + name;
    if (to === from) return;
    setError('');
    try {
      const j = await post('/api/rename', { from, to });
      if (j.error) throw new Error(j.error);
      load(); loadGit();
    } catch (e) { showError(e); }
  };

  const remove = async (p: string, isDir: boolean) => {
    if (!window.confirm(`Delete "${p}"${isDir ? ' and everything inside it' : ''}? This cannot be undone.`)) return;
    setError('');
    try {
      const r = await fetch(`/api/file?path=${encodeURIComponent(p)}`, { method: 'DELETE' });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      load(); loadGit();
    } catch (e) { showError(e); }
  };

  const toggle = (p: string) =>
    setCollapsed((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; });

  const q = query.trim().toLowerCase();
  const fileEntries = entries.filter((e) => !e.dir);
  const filtered = q ? fileEntries.filter((f) => f.path.toLowerCase().includes(q) || f.name.toLowerCase().includes(q)) : null;

  const actionButtons = (node: { path: string; name: string; dir: boolean }, extra?: ReactNode) => (
    <span className="tree-actions">
      {extra}
      <button className="tree-act" title="Rename" onClick={() => setRenaming(node.path)}>✎</button>
      <button className="tree-act danger" title="Delete" onClick={() => remove(node.path, node.dir)}>🗑</button>
    </span>
  );

  const renderNode = (n: TreeNode, depth: number): ReactNode => {
    if (renaming === n.path) {
      return (
        <div key={n.path} className="tree-node" style={{ paddingLeft: depth * 14 }}>
          <NameInput initial={n.name} onSubmit={submitRename} onCancel={() => setRenaming(null)} />
        </div>
      );
    }
    if (n.dir) {
      const open = !collapsed.has(n.path);
      return (
        <div key={n.path} className="tree-node">
          <div className="tree-row">
            <div
              className="tree-dir-row"
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => toggle(n.path)}
              title={n.path}
            >
              <span className="chev">{open ? '▾' : '▸'}</span>
              <span className="dir-name">{n.name}</span>
            </div>
            {actionButtons(n, (
              <button
                className="tree-act"
                title="New file inside"
                onClick={() => { setCreating({ kind: 'file', dir: n.path }); setError(''); }}
              >+</button>
            ))}
          </div>
          {open && n.children.map((c) => renderNode(c, depth + 1))}
        </div>
      );
    }
    return (
      <div key={n.path} className="tree-node">
        <div className="tree-row">
          <div
            className="tree-file"
            style={{ paddingLeft: 22 + depth * 14 }}
            onClick={() => onOpen(n.path)}
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-ide-path', n.path);
              e.dataTransfer.setData('text/plain', n.path);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            draggable
            title={`${n.path} — drag into chat to mention`}
          >
            <FileBadge name={n.name} />
            <span className="fi-name">{n.name}</span>
          </div>
          {actionButtons(n)}
        </div>
      </div>
    );
  };

  return (
    <div className={`file-tree${fill ? ' fill' : ''}`} style={!fill && width ? { width } : undefined}>
      <div className="file-tree-header">
        <span>Explorer</span>
        <span className="tree-header-actions">
          {git.git && <span className="git-info" title={`${git.changed} changed files`}>⎇ {git.branch} {git.changed ? `(${git.changed})` : ''}</span>}
          <button className="tree-act" title="New file" onClick={() => { setCreating({ kind: 'file', dir: '' }); setError(''); }}>+ file</button>
          <button className="tree-act" title="New folder" onClick={() => { setCreating({ kind: 'dir', dir: '' }); setError(''); }}>+ folder</button>
          {onCollapse && <button className="tree-act" title="Hide explorer" onClick={onCollapse}>–</button>}
        </span>
      </div>
      {git.git && (
        <div className="explorer-tabs">
          <button className={view === 'files' ? 'on' : ''} onClick={() => setView('files')}>Files</button>
          <button className={view === 'git' ? 'on' : ''} onClick={() => setView('git')}>
            Git{git.changed ? ` · ${git.changed}` : ''}
          </button>
        </div>
      )}
      {view === 'files' && (
        <div className="file-tree-search">
          <input
            placeholder="Search files & content…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      )}
      <div className="file-tree-body">
        {view === 'git' ? (
          <>
            {error && <div className="tree-error">{error}</div>}
            {gitFiles.length === 0 && <div className="tree-empty">working tree clean</div>}
            {gitFiles.map((f) => (
              <div key={f.path} className="git-file" onClick={() => openDiff(f.path)} title={f.path}>
                <span className={`git-badge st-${f.status}`}>{f.status}</span>
                <span className="fi-name">{f.path}</span>
              </div>
            ))}
            <div className="git-commit">
              <input
                placeholder="commit message…"
                value={commitMsg}
                onChange={(e) => setCommitMsg(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
              />
              <button onClick={commit} disabled={!commitMsg.trim() || committing}>
                {committing ? '…' : 'Commit'}
              </button>
            </div>
          </>
        ) : (
        <>
        {error && <div className="tree-error">{error}</div>}
        {creating && (
          <div className="tree-row">
            <NameInput
              placeholder={creating.kind === 'file' ? (creating.dir ? `${creating.dir}/file.ts` : 'new-file.ts') : (creating.dir ? `${creating.dir}/folder` : 'new-folder')}
              onSubmit={create}
              onCancel={() => setCreating(null)}
            />
          </div>
        )}
        {q ? (
          <>
            {hits.length > 0 && (
              <div>
                <div className="tree-dir">content matches</div>
                {hits.slice(0, 30).map((h, i) => (
                  <div key={i} className="tree-hit" onClick={() => onOpen(h.path, h.line)} title={`${h.path}:${h.line}`}>
                    <span className="hit-path">{h.path}:{h.line}</span>
                    <span className="hit-text">{h.text}</span>
                  </div>
                ))}
              </div>
            )}
            {filtered && filtered.length > 0 && (
              <div>
                <div className="tree-dir">files</div>
                {filtered.map((f) => (
                  <div key={f.path} className="tree-row">
                    <div className="tree-file" style={{ paddingLeft: 22 }} onClick={() => onOpen(f.path)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('application/x-ide-path', f.path);
                        e.dataTransfer.setData('text/plain', f.path);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      draggable title={`${f.path} — drag into chat to mention`}>
                      <FileBadge name={f.name} />
                      <span className="fi-name">{f.path}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {hits.length === 0 && (!filtered || filtered.length === 0) && (
              <div className="tree-empty">no matches</div>
            )}
          </>
        ) : (
          <>
            {buildTree(entries).map((n) => renderNode(n, 0))}
            {fileEntries.length === 0 && <div className="tree-empty">workspace is empty</div>}
          </>
        )}
        </>
        )}
      </div>
      {diff && (
        <div className="diff-overlay" onClick={() => setDiff(null)}>
          <div className="diff-modal" onClick={(e) => e.stopPropagation()}>
            <div className="diff-head">
              <span className="diff-path">{diff.path}</span>
              <button className="diff-close" onClick={() => setDiff(null)}>×</button>
            </div>
            <div className="diff-body">
              {diff.diff.split('\n').map((l, i) => (
                <div key={i} className={
                  l.startsWith('+') && !l.startsWith('+++') ? 'dl-add'
                  : l.startsWith('-') && !l.startsWith('---') ? 'dl-del'
                  : l.startsWith('@@') ? 'dl-hunk'
                  : l.startsWith('diff ') || l.startsWith('index ') || l.startsWith('---') || l.startsWith('+++') ? 'dl-meta'
                  : ''
                }>{l || ' '}</div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
