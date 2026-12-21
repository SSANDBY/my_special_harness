import { useEffect, useRef, useState } from 'react';
import type { ClipboardEvent, DragEvent, KeyboardEvent, ReactNode } from 'react';
import { sendWS, subscribeWS } from '../socket';

type Item =
  | { kind: 'user'; text: string; images?: PastedImage[] }
  | { kind: 'agent-text'; text: string }
  | { kind: 'thought'; text: string; open: boolean }
  | { kind: 'tool'; id: string; title: string; toolKind?: string; status?: string; detail?: string }
  | { kind: 'plan'; entries: any[] }
  | { kind: 'error'; text: string };

interface PastedImage { name: string; mimeType: string; data: string }

// short chime when the agent finishes (resumes AudioContext after first user gesture)
let actx: AudioContext | null = null;
function chime() {
  try {
    actx ??= new AudioContext();
    if (actx.state === 'suspended') void actx.resume();
    const t = actx.currentTime;
    [660, 880, 1320].forEach((f, i) => {
      const o = actx!.createOscillator();
      const g = actx!.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const s = t + i * 0.08;
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.12, s + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.3);
      o.connect(g); g.connect(actx!.destination);
      o.start(s); o.stop(s + 0.35);
    });
  } catch { /* audio unavailable */ }
}

function flashTitle() {
  if (!document.hidden) return;
  const orig = document.title;
  document.title = '● Ultimate Harness — done';
  const restore = () => { document.title = orig; document.removeEventListener('visibilitychange', restore); window.removeEventListener('focus', restore); };
  document.addEventListener('visibilitychange', restore);
  window.addEventListener('focus', restore);
}

const MODES = [
  { id: 'bypass', label: 'Bypass' },
  { id: 'smart', label: 'Smart' },
  { id: 'accept-edits', label: 'Code' },
  { id: 'plan', label: 'Plan' },
  { id: 'ask', label: 'Ask' },
];

export default function ChatPanel({ onCollapse }: { onCollapse?: () => void }) {
  // restore cached history from localStorage (server replay covers restarts)
  const boot = useRef<{ active?: string; map: Record<string, Item[]> } | null>(null);
  if (boot.current === null) {
    try {
      const s = JSON.parse(localStorage.getItem('ide-chat-state') || 'null');
      boot.current = s && typeof s === 'object' ? { active: s.active, map: s.map ?? {} } : { map: {} };
    } catch { boot.current = { map: {} }; }
  }
  const [items, setItems] = useState<Item[]>(() => (boot.current!.active ? boot.current!.map[boot.current!.active] ?? [] : []));
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState('bypass');
  const [usage, setUsage] = useState<{ used: number; size: number } | null>(null);
  const [watch, setWatch] = useState(() => localStorage.getItem('watch') !== 'off');
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [selIdx, setSelIdx] = useState(0);
  const [fileList, setFileList] = useState<string[] | null>(null);
  const fileListAt = useRef(0);
  const [images, setImages] = useState<PastedImage[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [queue, setQueue] = useState<{ prompt: string; images?: PastedImage[] }[]>([]);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const runningRef = useRef(false);
  const textIdx = useRef(-1);
  const thoughtIdx = useRef(-1);
  const userTextIdx = useRef(-1);
  const toolIdx = useRef(new Map<string, number>());
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // per-chat message history, keyed by chat key
  const histories = useRef(new Map<string, Item[]>(Object.entries(boot.current!.map)));
  const prevBucket = useRef<string>(boot.current!.active ?? '__none');

  const patch = (fn: (copy: Item[]) => void) => setItems((m) => { const c = [...m]; fn(c); return c; });

  useEffect(() => {
    const unsub = subscribeWS((msg) => {
      if (msg.type === 'acp-event') {
        const u = msg.event;
        if (u.sessionUpdate !== 'user_message_chunk') userTextIdx.current = -1;
        switch (u.sessionUpdate) {
          case 'user_message_chunk': {
            if (!msg.replay) break;
            const t = u.content?.text ?? '';
            patch((c) => {
              if (userTextIdx.current >= 0 && c[userTextIdx.current]?.kind === 'user') {
                (c[userTextIdx.current] as any).text += t;
              } else {
                userTextIdx.current = c.length;
                c.push({ kind: 'user', text: t });
              }
            });
            break;
          }
          case 'agent_message_chunk': {
            const t = u.content?.text ?? '';
            patch((c) => {
              if (thoughtIdx.current >= 0 && c[thoughtIdx.current]) (c[thoughtIdx.current] as any).open = false;
              if (textIdx.current >= 0 && c[textIdx.current]) {
                (c[textIdx.current] as any).text += t;
              } else {
                textIdx.current = c.length;
                c.push({ kind: 'agent-text', text: t });
              }
            });
            break;
          }
          case 'agent_thought_chunk': {
            const t = u.content?.text ?? '';
            patch((c) => {
              if (thoughtIdx.current >= 0 && c[thoughtIdx.current]) {
                (c[thoughtIdx.current] as any).text += t;
              } else {
                thoughtIdx.current = c.length;
                c.push({ kind: 'thought', text: t, open: true });
              }
            });
            break;
          }
          case 'tool_call': {
            const id = u.toolCallId ?? `t${toolIdx.current.size}`;
            patch((c) => {
              toolIdx.current.set(id, c.length);
              c.push({
                kind: 'tool', id,
                title: u.title ?? u.kind ?? 'tool',
                toolKind: u.kind, status: u.status,
                detail: summarizeInput(u.rawInput),
              });
            });
            break;
          }
          case 'tool_call_update': {
            const id = u.toolCallId;
            const idx = id ? toolIdx.current.get(id) : undefined;
            if (idx !== undefined) {
              patch((c) => {
                const it = c[idx] as any;
                if (u.status) it.status = u.status;
                if (u.title) it.title = u.title;
                if (u.rawOutput) it.detail = summarizeOutput(u.rawOutput);
              });
            }
            break;
          }
          case 'plan':
            patch((c) => c.push({ kind: 'plan', entries: u.entries ?? [] }));
            break;
          case 'usage_update':
            if (u.used != null && u.size) setUsage({ used: u.used, size: u.size });
            break;
        }
      } else if (msg.type === 'chat-list') {
        const nk = msg.active ?? null;
        const prev = prevBucket.current;
        if (nk !== prev) {
          prevBucket.current = nk ?? '__none';
          setQueue([]);
          setItems((cur) => {
            const hadPrev = !!prev && prev !== '__none';
            if (hadPrev) histories.current.set(prev, cur);
            const saved = (nk && histories.current.get(nk)) || [];
            // no previous chat (first message ever): keep current items —
            // they belong to the chat the server just created
            return hadPrev ? saved : [...saved, ...cur];
          });
          textIdx.current = -1;
          thoughtIdx.current = -1;
          userTextIdx.current = -1;
          toolIdx.current.clear();
          setUsage(null);
        }
      } else if (msg.type === 'watch-state') {
        setWatch(msg.enabled);
      } else if (msg.type === 'chat-status') {
        const r = msg.status === 'running';
        setRunning(r);
        runningRef.current = r;
        if (!r) flushRef.current();
      } else if (msg.type === 'chat-done' || msg.type === 'chat-error') {
        textIdx.current = -1;
        thoughtIdx.current = -1;
        userTextIdx.current = -1;
        toolIdx.current.clear();
        if (msg.type === 'chat-error') patch((c) => c.push({ kind: 'error', text: msg.error }));
        chime();
        flashTitle();
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [items]);

  // persist rendered history to localStorage (debounced, trimmed)
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const map: Record<string, Item[]> = {};
        for (const [k, v] of histories.current) map[k] = trimItems(v);
        map[prevBucket.current] = trimItems(items);
        localStorage.setItem('ide-chat-state', JSON.stringify({ active: prevBucket.current, map }));
      } catch { /* storage full */ }
    }, 800);
    return () => clearTimeout(t);
  }, [items]);

  // sync watch preference with server on mount
  useEffect(() => {
    const w = localStorage.getItem('watch') !== 'off';
    sendWS({ type: 'watch', enabled: w });
  }, []);

  // "Ask Harness about this" from the editor context menu → prefill input
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!d?.code) return;
      const lang = d.language && d.language !== 'plaintext' ? d.language : '';
      const safe = String(d.code).replace(/```/g, "`\u200b``");
      const header = d.path
        ? `About \`${d.path}\` (lines ${d.start}-${d.end}):\n\n\`\`\`${lang}\n${safe}\n\`\`\`\n\n`
        : `About this code:\n\n\`\`\`${lang}\n${safe}\n\`\`\`\n\n`;
      setInput((cur) => header + cur);
      inputRef.current?.focus();
    };
    window.addEventListener('ide-ask-about', h);
    return () => window.removeEventListener('ide-ask-about', h);
  }, []);

  const toggleWatch = () => {
    const next = !watch;
    setWatch(next);
    localStorage.setItem('watch', next ? 'on' : 'off');
    sendWS({ type: 'watch', enabled: next });
  };

  const doDispatch = (prompt: string, imgs?: PastedImage[]) => {
    textIdx.current = -1;
    thoughtIdx.current = -1;
    toolIdx.current.clear();
    patch((c) => c.push({ kind: 'user', text: prompt, images: imgs?.length ? imgs : undefined }));
    sendWS({ type: 'chat', prompt, mode, images: imgs?.length ? imgs : undefined });
  };

  const dispatch = (prompt: string, imgs?: PastedImage[]) => {
    if (runningRef.current) {
      // agent busy — queue it, auto-sent on idle
      setQueue((q) => [...q, { prompt, images: imgs?.length ? imgs : undefined }]);
      return;
    }
    doDispatch(prompt, imgs);
  };

  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => {
    const q = queueRef.current;
    if (!q.length) return;
    const [next, ...rest] = q;
    queueRef.current = rest;
    setQueue(rest);
    doDispatch(next.prompt, next.images);
  };

  const send = () => {
    const prompt = input.trim();
    if (!prompt && images.length === 0) return;
    setInput('');
    const imgs = images;
    setImages([]);
    dispatch(prompt || '(see attached image)', imgs);
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files.slice(0, 4)) {
      const r = new FileReader();
      r.onload = () => {
        const url = String(r.result || '');
        const data = url.slice(url.indexOf(',') + 1);
        setImages((im) => [...im, { name: f.name || 'image.png', mimeType: f.type, data }].slice(-4));
      };
      r.readAsDataURL(f);
    }
  };

  const editMsg = (text: string) => {
    setInput(text);
    inputRef.current?.focus();
  };

  // insert @path mention at the caret (used by drag & drop from the file tree)
  const insertPath = (p: string) => {
    const ta = inputRef.current;
    const pos = ta?.selectionStart ?? input.length;
    const next = input.slice(0, pos) + `@${p} ` + input.slice(pos);
    setInput(next);
    setMention(null);
    requestAnimationFrame(() => {
      const c = pos + p.length + 2;
      ta?.focus();
      ta?.setSelectionRange(c, c);
    });
  };

  const onDropFile = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const p = e.dataTransfer.getData('application/x-ide-path');
    if (p) insertPath(p);
  };

  const retryMsg = (text: string) => dispatch(text);

  // ---- @file mentions ----
  const ensureFiles = () => {
    if (fileList && Date.now() - fileListAt.current < 10000) return;
    fetch('/api/files').then((r) => r.json()).then((j) => {
      fileListAt.current = Date.now();
      setFileList((Array.isArray(j) ? j : j.files ?? []).filter((f: any) => !f.dir).map((f: any) => f.path));
    }).catch(() => {});
  };

  const detectMention = (ta: HTMLTextAreaElement) => {
    const pos = ta.selectionStart ?? 0;
    const before = ta.value.slice(0, pos);
    const m = /(^|\s)@([\w./-]*)$/.exec(before);
    if (m) {
      setMention({ start: pos - m[2].length - 1, query: m[2] });
      setSelIdx(0);
      ensureFiles();
    } else {
      setMention(null);
    }
  };

  const mentionMatches = mention
    ? (fileList ?? [])
        .filter((p) => p.toLowerCase().includes(mention.query.toLowerCase()))
        .sort((a, b) => {
          const qa = mention.query.toLowerCase();
          const sa = a.toLowerCase().startsWith(qa) ? 0 : 1;
          const sb = b.toLowerCase().startsWith(qa) ? 0 : 1;
          return sa - sb || a.length - b.length || a.localeCompare(b);
        })
        .slice(0, 12)
    : [];

  const pickMention = (path: string) => {
    if (!mention) return;
    const ta = inputRef.current;
    const caret = ta?.selectionStart ?? input.length;
    const next = input.slice(0, mention.start) + `@${path} ` + input.slice(caret);
    setInput(next);
    setMention(null);
    requestAnimationFrame(() => {
      const p = mention.start + path.length + 2;
      ta?.focus();
      ta?.setSelectionRange(p, p);
    });
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && mentionMatches.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSelIdx((i) => (i + 1) % mentionMatches.length); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSelIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pickMention(mentionMatches[selIdx]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setMention(null); return; }
    } else if (mention && e.key === 'Escape') {
      setMention(null); return;
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
  };

  const clear = () => { sendWS({ type: 'chat-new' }); };

  const exportChat = () => {
    const md = items.map((it) => {
      switch (it.kind) {
        case 'user': return `## You\n\n${it.text}`;
        case 'agent-text': return it.text;
        case 'thought': return `> _thinking:_ ${it.text.slice(0, 400)}`;
        case 'tool': return `- tool: ${it.title}${it.detail ? ` — \`${it.detail}\`` : ''} (${it.status || 'pending'})`;
        case 'plan': return `**Plan**\n${it.entries.map((e: any) => `- ${e.content || e.title || ''}`).join('\n')}`;
        case 'error': return `**Error:** ${it.text}`;
      }
    }).filter(Boolean).join('\n\n');
    const blob = new Blob([`# Chat export\n\n${md}\n`], { type: 'text/markdown' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chat-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="chat-panel">
      <div className="chat-header">
        <span>Harness{usage ? ` · ctx ${Math.round((usage.used / usage.size) * 100)}%` : ''}</span>
        <div className="chat-header-right">
          <button
            className={`icon-btn watch-btn ${watch ? 'watch-on' : ''}`}
            onClick={toggleWatch}
            title={watch ? 'Watch mode: Harness reviews your edits automatically' : 'Watch mode off'}
          >
            {watch ? '◉' : '○'}
          </button>
          <select value={mode} onChange={(e) => setMode(e.target.value)} title="Session mode">
            {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
          <button className="icon-btn" onClick={exportChat} title="Export chat as markdown">⤓</button>
          <button className="icon-btn" onClick={clear} title="New chat">＋</button>
          {onCollapse && <button className="icon-btn" onClick={onCollapse} title="Hide chat">–</button>}
        </div>
      </div>
      <div className="chat-messages">
        {items.length === 0 && (
          <div className="chat-empty">
            <div className="empty-logo">◇</div>
            <div className="empty-title">Ask Harness to build or edit code</div>
            <div className="empty-sub">in this chat's own workspace</div>
            <div className="chat-suggestions">
              {['Explain what this workspace contains', 'Create a hello world file', 'Review my recent edits'].map((s) => (
                <button key={s} className="suggestion" onClick={() => { setInput(s); inputRef.current?.focus(); }}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {items.map((it, i) => (
          <ChatItem
            key={i}
            item={it}
            onEdit={it.kind === 'user' ? () => editMsg(it.text) : undefined}
            onRetry={it.kind === 'user' ? () => retryMsg(it.text) : undefined}
          />
        ))}
        <div ref={bottomRef} />
      </div>
      <div
        className={`chat-input${dragOver ? ' drag-over' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('application/x-ide-path')) { e.preventDefault(); setDragOver(true); }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDropFile}
      >
        {mention && mentionMatches.length > 0 && (
          <div className="mention-pop">
            {mentionMatches.map((p, i) => (
              <div
                key={p}
                className={`mention-item${i === selIdx ? ' sel' : ''}`}
                onMouseDown={(e) => { e.preventDefault(); pickMention(p); }}
                onMouseEnter={() => setSelIdx(i)}
              >
                <span className="mention-at">@</span>
                <span className="mention-path">{p}</span>
              </div>
            ))}
          </div>
        )}
        {queue.length > 0 && (
          <div className="queue-strip">
            {queue.map((m, i) => (
              <div key={i} className="queue-item" title={m.prompt}>
                <span className="queue-badge">queued</span>
                <span className="queue-text">{m.prompt}</span>
                <button onClick={() => { const nq = queue.filter((_, j) => j !== i); queueRef.current = nq; setQueue(nq); }}>×</button>
              </div>
            ))}
          </div>
        )}
        {images.length > 0 && (
          <div className="img-strip">
            {images.map((im, i) => (
              <div key={i} className="img-thumb">
                <img src={`data:${im.mimeType};${im.data}`} alt={im.name} />
                <button title="Remove" onClick={() => setImages((x) => x.filter((_, j) => j !== i))}>×</button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={inputRef}
          value={input}
          placeholder={running ? 'Harness is working — messages will queue…' : 'Ask Harness to do something…  (@ to attach a file)'}
          onChange={(e) => { setInput(e.target.value); detectMention(e.target); }}
          onKeyUp={(e) => detectMention(e.target as HTMLTextAreaElement)}
          onClick={(e) => detectMention(e.target as HTMLTextAreaElement)}
          onKeyDown={onInputKeyDown}
          onPaste={onPaste}
          rows={2}
        />
        <button onClick={send} disabled={!input.trim() && images.length === 0}>{running && queue.length ? `+${queue.length + 1}` : running ? '…' : 'Send'}</button>
      </div>
    </div>
  );
}

function summarizeInput(raw: any): string {
  if (!raw) return '';
  if (typeof raw === 'string') return raw.slice(0, 200);
  const s = raw.file_path || raw.path || raw.command || raw.query || raw.pattern || raw.url || '';
  return String(s).slice(0, 200);
}

function summarizeOutput(raw: any): string {
  if (raw == null) return '';
  const s = typeof raw === 'string' ? raw : JSON.stringify(raw);
  return s.slice(0, 300);
}

function ChatItem({ item, onEdit, onRetry }: { item: Item; onEdit?: () => void; onRetry?: () => void }) {
  const copyText =
    item.kind === 'user' || item.kind === 'agent-text' || item.kind === 'thought' || item.kind === 'error'
      ? item.text : null;
  const inner = (() => {
    switch (item.kind) {
      case 'user':
        return (
          <div className="msg msg-user">
            {item.images && item.images.length > 0 && (
              <div className="msg-imgs">
                {item.images.map((im, i) => <img key={i} src={`data:${im.mimeType};${im.data}`} alt={im.name} />)}
              </div>
            )}
            <pre>{item.text}</pre>
          </div>
        );
      case 'agent-text':
        return <div className="msg msg-agent">{renderMarkdown(item.text)}</div>;
      case 'thought':
        return (
          <details className="thought" open={item.open}>
            <summary>thinking</summary>
            <pre>{item.text}</pre>
          </details>
        );
      case 'tool':
        return (
          <div className={`tool-card status-${item.status || 'pending'}`}>
            <span className="tool-icon">{toolIcon(item.toolKind)}</span>
            <span className="tool-title">{item.title}</span>
            {item.detail && <span className="tool-detail" title={item.detail}>{item.detail}</span>}
            <span className="tool-status">{item.status || ''}</span>
          </div>
        );
      case 'plan':
        return (
          <div className="plan-card">
            <div className="plan-title">Plan</div>
            {item.entries.map((e: any, i: number) => (
              <div key={i} className="plan-entry">{statusIcon(e.status)} {e.content || e.title || ''}</div>
            ))}
          </div>
        );
      case 'error':
        return <div className="msg msg-error"><pre>{item.text}</pre></div>;
    }
  })();
  return (
    <div className="msg-wrap">
      {inner}
      <MsgActions text={copyText} onEdit={onEdit} onRetry={onRetry} />
    </div>
  );
}

function MsgActions({ text, onEdit, onRetry }: { text: string | null; onEdit?: () => void; onRetry?: () => void }) {
  const [copied, setCopied] = useState(false);
  if (text == null && !onEdit && !onRetry) return null;
  const copy = async () => {
    if (text == null) return;
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch {}
  };
  return (
    <div className="msg-actions">
      {text != null && <button title="Copy" onClick={copy}>{copied ? '✓' : '⧉'}</button>}
      {onEdit && <button title="Edit & resend" onClick={onEdit}>✎</button>}
      {onRetry && <button title="Retry" onClick={onRetry}>↻</button>}
    </div>
  );
}

// ---- lightweight markdown rendering for agent messages ----
function renderMarkdown(text: string): ReactNode {
  const segs: { code: boolean; lang: string; text: string }[] = [];
  const re = /```(\w*)\n?([\s\S]*?)```/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) segs.push({ code: false, lang: '', text: text.slice(last, m.index) });
    segs.push({ code: true, lang: m[1] || '', text: m[2].replace(/\n$/, '') });
    last = m.index + m[0].length;
  }
  if (last < text.length) segs.push({ code: false, lang: '', text: text.slice(last) });
  return segs.map((s, i) => (s.code
    ? <pre key={i} className="md-code"><code>{s.text}</code></pre>
    : <div key={i} className="md-flow">{renderBlocks(s.text)}</div>));
}

function renderBlocks(text: string): ReactNode {
  const out: ReactNode[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      out.push(<div key={out.length} className="md-p">{para.map((l, i) => <span key={i}>{i ? <br /> : null}{inline(l)}</span>)}</div>);
      para = [];
    }
  };
  for (const line of text.split('\n')) {
    const h = /^(#{1,4})\s+(.*)/.exec(line);
    const li = /^\s*[-*•]\s+(.*)/.exec(line);
    const oli = /^(\s*)(\d+)[.)]\s+(.*)/.exec(line);
    if (h) { flush(); out.push(<div key={out.length} className={`md-h md-h${h[1].length}`}>{inline(h[2])}</div>); }
    else if (li) { flush(); out.push(<div key={out.length} className="md-li"><span className="md-bullet">•</span>{inline(li[1])}</div>); }
    else if (oli) { flush(); out.push(<div key={out.length} className="md-li"><span className="md-bullet">{oli[2]}.</span>{inline(oli[3])}</div>); }
    else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return out;
}

function inline(s: string): ReactNode {
  return s.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g).map((part, i) => {
    if (part.length > 1 && part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="md-code-inline">{part.slice(1, -1)}</code>;
    }
    if (part.length > 3 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    if (part.length > 2 && part.startsWith('*') && part.endsWith('*')) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (lm) return <a key={i} className="md-link" href={lm[2]} target="_blank" rel="noreferrer">{lm[1]}</a>;
    return part;
  });
}

function trimItems(list: Item[]): Item[] {
  return list.slice(-150).map((it) => {
    const c: any = { ...it };
    delete c.images; // don't persist base64 in localStorage
    if (typeof c.text === 'string') c.text = c.text.slice(0, 8000);
    if (typeof c.detail === 'string') c.detail = c.detail.slice(0, 2000);
    return c;
  });
}

function toolIcon(kind?: string) {
  return ({ execute: '▸', read: '≡', edit: '✎', search: '⌕', fetch: '⇄', think: '…' } as Record<string, string>)[kind || ''] ?? '·';
}
function statusIcon(s?: string) {
  return ({ pending: '○', in_progress: '◐', completed: '●' } as Record<string, string>)[s || ''] ?? '○';
}
