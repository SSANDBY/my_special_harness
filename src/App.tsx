import { useEffect, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import ChatPanel from './components/ChatPanel';
import SessionList from './components/SessionList';
import FileTree from './components/FileTree';
import EditorArea from './components/EditorArea';
import TerminalPanel from './components/TerminalPanel';
import WorkspacePicker from './components/WorkspacePicker';
import SettingsPanel from './components/SettingsPanel';
import ReviewPanel from './components/ReviewPanel';
import CommandPalette from './components/CommandPalette';
import type { Cmd } from './components/CommandPalette';
import ErrorBoundary from './ErrorBoundary';
import { onWSStatus, sendWS, subscribeWS } from './socket';
import './App.css';

export default function App() {
  const [openRequest, setOpenRequest] = useState<{ path: string; line?: number; n: number } | null>(null);
  const [workspace, setWorkspace] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [termH, setTermH] = useState(180);
  const [wsConnected, setWsConnected] = useState(true);
  const [col, setCol] = useState(() => {
    try { return { chat: false, sessions: false, files: false, editor: false, term: false, ...JSON.parse(localStorage.getItem('panel-col') || '{}') }; }
    catch { return { chat: false, sessions: false, files: false, editor: false, term: false }; }
  });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewCount, setReviewCount] = useState(0);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [chatW, setChatW] = useState(() => Number(localStorage.getItem('chatW')) || 580);
  const [filesW, setFilesW] = useState(() => Number(localStorage.getItem('filesW')) || 230);
  const [sessW, setSessW] = useState(() => Number(localStorage.getItem('sessW')) || 180);
  const toggle = (k: keyof typeof col) => setCol((c) => ({ ...c, [k]: !c[k] }));

  // persist panel sizes + collapse state
  useEffect(() => {
    localStorage.setItem('chatW', String(chatW));
    localStorage.setItem('filesW', String(filesW));
    localStorage.setItem('sessW', String(sessW));
  }, [chatW, filesW, sessW]);
  useEffect(() => {
    localStorage.setItem('panel-col', JSON.stringify(col));
  }, [col]);

  // keyboard shortcuts
  useEffect(() => {
    const h = (e: globalThis.KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === 's') { e.preventDefault(); window.dispatchEvent(new Event('ide-save')); }
      else if (mod && k === 'b') { e.preventDefault(); toggle('chat'); }
      else if (mod && k === 'k') { e.preventDefault(); setPaletteOpen((v) => !v); }
      else if (e.key === 'Escape') { setPaletteOpen(false); setSettingsOpen(false); setPickerOpen(false); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const commands: Cmd[] = [
    { label: 'Toggle chat panel', hint: 'Ctrl+B', run: () => toggle('chat') },
    { label: 'Toggle chats list', run: () => toggle('sessions') },
    { label: 'Toggle file explorer', run: () => toggle('files') },
    { label: 'Toggle editor', run: () => toggle('editor') },
    { label: 'Toggle terminal', run: () => toggle('term') },
    { label: 'Save current file', hint: 'Ctrl+S', run: () => window.dispatchEvent(new Event('ide-save')) },
    { label: 'Find in file', hint: 'Ctrl+F', run: () => window.dispatchEvent(new Event('ide-find')) },
    { label: 'Toggle split editor', run: () => window.dispatchEvent(new Event('ide-split')) },
    { label: 'Review pending file changes', run: () => setReviewOpen(true) },
    { label: 'New chat', run: () => sendWS({ type: 'chat-new' }) },
    { label: 'Toggle watch mode', run: () => sendWS({ type: 'watch', enabled: !localStorage.getItem('watch') }), hint: 'via chat' },
  ];

  useEffect(() => {
    fetch('/api/workspace').then((r) => r.json()).then((j) => setWorkspace(j.path)).catch(() => {});
    const unsubStatus = onWSStatus(setWsConnected);
    const unsubWs = subscribeWS((msg) => {
      if (msg.type === 'workspace-changed' && msg.path) setWorkspace(msg.path);
      if (msg.type === 'reviews-changed') setReviewCount(msg.count ?? 0);
    });
    fetch('/api/reviews').then((r) => r.json()).then((j) => setReviewCount((j.reviews ?? []).length)).catch(() => {});
    return () => { unsubStatus(); unsubWs(); };
  }, []);

  const openFile = (p: string, line?: number) => setOpenRequest({ path: p, line, n: Date.now() });

  const pickWorkspace = async (p: string) => {
    const r = await fetch('/api/workspace', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }),
    });
    const j = await r.json();
    if (j.ok) { setWorkspace(j.path); setPickerOpen(false); }
    else alert(j.error || 'failed');
  };

  return (
    <div className="app">
      <div className="topbar">
        <span className="logo">Ultimate Harness</span>
        <button className="ws-btn" onClick={() => setPickerOpen((v) => !v)} title="Change workspace">
          {workspace || '…'}
        </button>
        {pickerOpen && <WorkspacePicker current={workspace} onPick={pickWorkspace} onClose={() => setPickerOpen(false)} />}
        <span className="topbar-right">
          {reviewCount > 0 && (
            <button className="review-pill" onClick={() => setReviewOpen(true)} title="Review pending file changes">
              Review {reviewCount}
            </button>
          )}
          <button className="icon-btn topbar-gear" onClick={() => setSettingsOpen((v) => !v)} title="API keys & settings">⚙</button>
          <span className={`ws-dot ${wsConnected ? 'on' : 'off'}`} title={wsConnected ? 'connected' : 'reconnecting…'} />
        </span>
        {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
        {reviewOpen && <ReviewPanel onClose={() => setReviewOpen(false)} />}
        {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      </div>
      <div className="main">
        <div
          className="chat-wrap"
          style={col.chat
            ? { width: col.sessions ? 'auto' : 220, minWidth: 0 }
            : { width: chatW, minWidth: 0, maxWidth: '52%' }}
        >
          {col.sessions ? (
            <CollapseStrip vertical label="Chats" onExpand={() => toggle('sessions')} />
          ) : (
            <ErrorBoundary name="sessions"><SessionList width={sessW} onCollapse={() => toggle('sessions')} /></ErrorBoundary>
          )}
          {!col.sessions && !col.chat && (
            <VSplitter value={sessW} min={120} max={420} onChange={setSessW} />
          )}
          {col.chat ? (
            <CollapseStrip vertical label="Chat" onExpand={() => toggle('chat')} />
          ) : (
            <ErrorBoundary name="chat"><ChatPanel onCollapse={() => toggle('chat')} /></ErrorBoundary>
          )}
        </div>
        <VSplitter value={chatW} min={320} max={Math.floor(window.innerWidth * 0.5)} onChange={setChatW} />
        <div className="center-col">
          <div className={`center-top${col.editor ? ' solo-files' : ''}`}>
            {col.files ? (
              <CollapseStrip vertical label="Files" onExpand={() => toggle('files')} />
            ) : (
              <ErrorBoundary name="explorer"><FileTree onOpen={openFile} workspace={workspace} fill={col.editor} width={filesW} onCollapse={() => toggle('files')} /></ErrorBoundary>
            )}
            {!col.files && !col.editor && (
              <VSplitter value={filesW} min={160} max={480} onChange={setFilesW} />
            )}
            {col.editor ? (
              <CollapseStrip vertical label="Editor" onExpand={() => toggle('editor')} />
            ) : (
              <ErrorBoundary name="editor"><EditorArea openRequest={openRequest} workspace={workspace} onCollapse={() => toggle('editor')} /></ErrorBoundary>
            )}
          </div>
          {!col.term && (
            <div
              className="splitter"
              onMouseDown={(e) => {
                const startY = e.clientY;
                const startH = termH;
                const move = (ev: MouseEvent) => setTermH(Math.max(80, Math.min(600, startH + (startY - ev.clientY))));
                const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
                window.addEventListener('mousemove', move);
                window.addEventListener('mouseup', up);
              }}
            />
          )}
          {col.term ? (
            <CollapseStrip label="Terminal" onExpand={() => toggle('term')} />
          ) : (
            <ErrorBoundary name="terminal"><TerminalPanel key={workspace} height={termH} workspace={workspace} onCollapse={() => toggle('term')} /></ErrorBoundary>
          )}
        </div>
      </div>
    </div>
  );
}

function VSplitter({ value, min, max, onChange }: { value: number; min: number; max: number; onChange: (w: number) => void }) {
  const onMouseDown = (e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startV = value;
    const move = (ev: MouseEvent) => onChange(Math.min(max, Math.max(min, startV + ev.clientX - startX)));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return <div className="vsplitter" onMouseDown={onMouseDown} />;
}

function CollapseStrip({ vertical, label, onExpand }: { vertical?: boolean; label: string; onExpand: () => void }) {
  return (
    <div
      className={`collapse-strip${vertical ? ' v' : ''}`}
      onClick={onExpand}
      title={`Show ${label}`}
    >
      {vertical ? (
        <>
          <span className="strip-label">{label}</span>
          <span className="strip-icon">»</span>
        </>
      ) : (
        <>
          <span className="strip-icon">⌃</span>
          <span className="strip-label">{label}</span>
        </>
      )}
    </div>
  );
}
