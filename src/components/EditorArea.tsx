import { useEffect, useRef, useState } from 'react';
import * as monaco from 'monaco-editor';
import type * as Monaco from 'monaco-editor';
import MonacoEditor from './MonacoEditor';
import { subscribeWS, sendWS } from '../socket';

interface OpenFile { path: string; content: string; dirty?: boolean }
interface OpenRequest { path: string; line?: number; n: number }

// 1-based line ranges in `b` that differ from `a` (LCS-based, capped)
export function diffLineRanges(aText: string, bText: string): { start: number; end: number }[] {
  const a = aText.split('\n');
  const b = bText.split('\n');
  const n = a.length, m = b.length;
  if ((n + 1) * (m + 1) > 4_000_000) {
    // fallback: common prefix/suffix → single hunk
    let p = 0;
    while (p < n && p < m && a[p] === b[p]) p++;
    let s = 0;
    while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) s++;
    return p < m - s ? [{ start: p + 1, end: Math.max(m - s, p + 1) }] : [];
  }
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] = a[i] === b[j]
        ? dp[(i + 1) * w + j + 1] + 1
        : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ranges: { start: number; end: number }[] = [];
  let i = 0, j = 0, open = -1;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      if (open >= 0) { ranges.push({ start: open + 1, end: j }); open = -1; }
      i++; j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) {
      if (open < 0) open = j;
      i++;
    } else {
      if (open < 0) open = j;
      j++;
    }
  }
  if (open >= 0) ranges.push({ start: open + 1, end: m });
  return ranges;
}

export default function EditorArea({ openRequest, workspace, onCollapse }: { openRequest: OpenRequest | null; workspace: string; onCollapse?: () => void }) {
  const [tabs, setTabs] = useState<OpenFile[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [split, setSplit] = useState(false);
  const [rightPath, setRightPath] = useState<string | null>(null);
  const [splitPct, setSplitPct] = useState(() => Number(localStorage.getItem('splitPct')) || 50);
  const dirtyRef = useRef<Set<string>>(new Set());
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const rightEditorRef = useRef<{ ed: Monaco.editor.IStandaloneCodeEditor; path: string } | null>(null);
  const pendingLine = useRef<number | undefined>(undefined);
  const editTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // report editor changes to the agent (debounced) so it sees them as context
  const reportEdit = (path: string, content: string) => {
    clearTimeout(editTimers.current.get(path));
    editTimers.current.set(path, setTimeout(() => {
      sendWS({ type: 'user-edit', path, content });
    }, 800));
  };

  const handleChange = (f: OpenFile, v: string) => {
    dirtyRef.current.add(f.path);
    reportEdit(f.path, v);
    setTabs((t) => t.map((x) => (x.path === f.path ? { ...x, content: v, dirty: true } : x)));
  };

  const openFile = async (p: string, line?: number) => {
    if (tabs.some((t) => t.path === p)) {
      setActive(p);
      if (line) { pendingLine.current = line; revealLine(line); }
      return;
    }
    try {
      const r = await fetch(`/api/file?path=${encodeURIComponent(p)}`);
      const j = await r.json();
      if (j.content === undefined) return;
      setTabs((t) => [...t, { path: p, content: j.content }]);
      setActive(p);
      if (line) pendingLine.current = line;
    } catch { /* ignore */ }
  };

  const revealLine = (line: number) => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.revealLineInCenter(line);
    ed.setPosition({ lineNumber: line, column: 1 });
    ed.focus();
  };

  const onMount = (editor: Monaco.editor.IStandaloneCodeEditor) => {
    editorRef.current = editor;
    if (pendingLine.current) { revealLine(pendingLine.current); pendingLine.current = undefined; }
    // right-click → "Ask Harness about this" sends the selection to chat
    editor.addAction({
      id: 'harness.ask-about',
      label: 'Ask Harness about this',
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 1.5,
      run: (ed) => {
        const sel = ed.getSelection();
        const model = ed.getModel();
        if (!sel || sel.isEmpty() || !model) return;
        const code = model.getValueInRange(sel);
        if (!code || code.length > 8000) return;
        const f = tabsRef.current.find((t) => t.path === activeRef.current);
        window.dispatchEvent(new CustomEvent('ide-ask-about', {
          detail: {
            path: f?.path ?? '', code,
            language: model.getLanguageId(),
            start: sel.startLineNumber, end: sel.endLineNumber,
          },
        }));
      },
    });
  };

  const findInEditor = (replace = false) => {
    const ed = editorRef.current;
    if (!ed) return;
    ed.focus();
    try {
      ed.trigger('ui', replace ? 'editor.action.startFindReplaceAction' : 'actions.find', null);
    } catch { /* action unavailable */ }
  };

  // palette commands: find in file / toggle split
  useEffect(() => {
    const onFind = () => findInEditor();
    const onSplit = () => setSplit((s) => !s);
    window.addEventListener('ide-find', onFind);
    window.addEventListener('ide-split', onSplit);
    return () => {
      window.removeEventListener('ide-find', onFind);
      window.removeEventListener('ide-split', onSplit);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // persist split ratio
  useEffect(() => { localStorage.setItem('splitPct', String(splitPct)); }, [splitPct]);

  useEffect(() => { if (openRequest) openFile(openRequest.path, openRequest.line); }, [openRequest]);

  // clear tabs when workspace changes
  useEffect(() => {
    setTabs([]);
    setActive(null);
    dirtyRef.current.clear();
    pendingLine.current = undefined;
  }, [workspace]);

  // apply change-highlight decorations to whichever pane shows the file
  const applyFlash = (path: string, ranges: { start: number; end: number }[]) => {
    const targets: Monaco.editor.IStandaloneCodeEditor[] = [];
    if (activeRef.current === path && editorRef.current) targets.push(editorRef.current);
    if (rightEditorRef.current?.path === path) targets.push(rightEditorRef.current.ed);
    for (const ed of targets) {
      const decos = ed.deltaDecorations([], ranges.slice(0, 300).map((r) => ({
        range: new monaco.Range(r.start, 1, r.end, 1),
        options: {
          isWholeLine: true,
          className: 'agent-changed-line',
          linesDecorationsClassName: 'agent-changed-gutter',
        },
      })));
      setTimeout(() => { try { ed.deltaDecorations(decos, []); } catch { /* editor gone */ } }, 6000);
    }
  };

  // compute diff now but decorate after Monaco syncs the new content —
  // setValue() would otherwise wipe the decorations instantly
  const pendingFlash = useRef<{ path: string; ranges: { start: number; end: number }[] } | null>(null);
  const flashChanged = (path: string, oldText: string, newText: string) => {
    const ranges = diffLineRanges(oldText, newText);
    if (!ranges.length) return;
    pendingFlash.current = { path, ranges };
    setTimeout(() => {
      const pf = pendingFlash.current;
      pendingFlash.current = null;
      if (pf) applyFlash(pf.path, pf.ranges);
    }, 150);
  };

  // reload file content when it changes on disk and isn't dirty
  useEffect(() => subscribeWS((msg) => {
    if (msg.type !== 'file-changed') return;
    const p = msg.path;
    setTabs((ts) => {
      const t = ts.find((x) => x.path === p);
      if (!t || dirtyRef.current.has(p)) return ts;
      fetch(`/api/file?path=${encodeURIComponent(p)}`).then((r) => r.json()).then((j) => {
        if (j.content === undefined) {
          // file was deleted or renamed away — close the tab unless it has unsaved edits
          if (!dirtyRef.current.has(p)) {
            setTabs((cur) => cur.filter((x) => x.path !== p));
            dirtyRef.current.delete(p);
            setActive((a) => (a === p ? null : a));
          }
          return;
        }
        const old = tabsRef.current.find((x) => x.path === p)?.content;
        if (old !== undefined && old !== j.content) flashChanged(p, old, j.content);
        setTabs((cur) => cur.map((x) => (x.path === p ? { ...x, content: j.content } : x)));
      });
      return ts;
    });
  }), []);

  const close = (p: string) => {
    setTabs((t) => t.filter((x) => x.path !== p));
    dirtyRef.current.delete(p);
    if (active === p) setActive(tabs.find((x) => x.path !== p)?.path ?? null);
  };

  const save = async (f: OpenFile) => {
    await fetch('/api/file', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: f.path, content: f.content }) });
    dirtyRef.current.delete(f.path);
    sendWS({ type: 'user-edit', path: f.path, content: f.content });
    setTabs((t) => t.map((x) => (x.path === f.path ? { ...x, dirty: false } : x)));
  };

  const activeFile = tabs.find((t) => t.path === active);
  const rightFile = (rightPath ? tabs.find((t) => t.path === rightPath) : null)
    ?? tabs.find((t) => t.path !== active) ?? activeFile ?? null;

  // global Ctrl+S → save active file
  const tabsRef = useRef(tabs);
  const activeRef = useRef(active);
  tabsRef.current = tabs;
  activeRef.current = active;
  useEffect(() => {
    const h = () => {
      for (const f of tabsRef.current) {
        if (dirtyRef.current.has(f.path)) save(f);
      }
    };
    window.addEventListener('ide-save', h);
    return () => window.removeEventListener('ide-save', h);
  }, []);

  return (
    <div className="editor-area">
      <div className="tab-bar">
        {tabs.map((t) => (
          <div key={t.path} className={`tab ${t.path === active ? 'tab-active' : ''}`} onClick={() => setActive(t.path)}>
            {t.dirty && <span className="dot">●</span>}
            {t.path.split('/').pop()}
            <span className="tab-close" onClick={(e) => { e.stopPropagation(); close(t.path); }}>×</span>
          </div>
        ))}
        {activeFile && (
          <button className="save-btn" onClick={() => save(activeFile)}>Save</button>
        )}
        {tabs.length > 0 && (
          <>
            <button className="icon-btn" onClick={() => setSplit((s) => !s)} title={split ? 'Close split' : 'Split editor'}>{split ? '◫' : '◧'}</button>
            <button className="icon-btn" onClick={() => findInEditor()} title="Find in file (Ctrl+F)">⌕</button>
            <button className="icon-btn" onClick={() => findInEditor(true)} title="Find & replace (Ctrl+H)">⇄</button>
          </>
        )}
        {onCollapse && <button className="icon-btn tab-collapse" onClick={onCollapse} title="Hide editor">–</button>}
      </div>
      <div className="editor-body">
        {split ? (
          <div className="editor-split">
            <div className="split-pane" style={{ width: `${splitPct}%` }}>
              {activeFile ? (
                <MonacoEditor
                  value={activeFile.content}
                  language={langOf(activeFile.path)}
                  onMount={onMount}
                  onChange={(v) => handleChange(activeFile, v)}
                />
              ) : (
                <div className="editor-empty">
                  <div className="empty-logo">◇</div>
                  <div>Select a file from the explorer</div>
                </div>
              )}
            </div>
            <div
              className="vsplitter"
              onMouseDown={(e) => {
                e.preventDefault();
                const body = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
                const startX = e.clientX;
                const startPct = splitPct;
                const move = (ev: MouseEvent) => setSplitPct(Math.min(80, Math.max(20, startPct + ((ev.clientX - startX) / body.width) * 100)));
                const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
                window.addEventListener('mousemove', move);
                window.addEventListener('mouseup', up);
              }}
            />
            <div className="split-pane" style={{ width: `${100 - splitPct}%` }}>
              <div className="split-head">
                <select value={rightFile?.path ?? ''} onChange={(e) => setRightPath(e.target.value)}>
                  {tabs.map((t) => <option key={t.path} value={t.path}>{t.path}</option>)}
                </select>
              </div>
              {rightFile ? (
                <MonacoEditor
                  key={rightFile.path}
                  value={rightFile.content}
                  language={langOf(rightFile.path)}
                  onMount={(ed) => { rightEditorRef.current = { ed, path: rightFile.path }; }}
                  onChange={(v) => handleChange(rightFile, v)}
                />
              ) : (
                <div className="editor-empty">
                  <div className="empty-logo">◇</div>
                  <div>Open a file to view it here</div>
                </div>
              )}
            </div>
          </div>
        ) : activeFile ? (
          <MonacoEditor
            value={activeFile.content}
            language={langOf(activeFile.path)}
            onMount={onMount}
            onChange={(v) => handleChange(activeFile, v)}
          />
        ) : (
          <div className="editor-empty">
            <div className="empty-logo">◇</div>
            <div>Select a file from the explorer</div>
            <div className="empty-hint">or ask Harness to create one in the chat</div>
          </div>
        )}
      </div>
    </div>
  );
}

function langOf(p: string) {
  const ext = p.split('.').pop()?.toLowerCase();
  return ({ ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', json: 'json', html: 'html', css: 'css', py: 'python', rs: 'rust', go: 'go', md: 'markdown', sh: 'shell', yml: 'yaml', yaml: 'yaml' } as Record<string, string>)[ext ?? ''] ?? 'plaintext';
}
