import { useEffect, useState } from 'react';
import ChatPanel from './components/ChatPanel';
import SessionList from './components/SessionList';
import FileTree from './components/FileTree';
import EditorArea from './components/EditorArea';
import TerminalPanel from './components/TerminalPanel';
import WorkspacePicker from './components/WorkspacePicker';
import SettingsPanel from './components/SettingsPanel';
import CommandPalette from './components/CommandPalette';
import type { Cmd } from './components/CommandPalette';
import ErrorBoundary from './ErrorBoundary';
import { onWSStatus, sendWS } from './socket';
import './App.css';

export default function App() {
  const [openRequest, setOpenRequest] = useState<{ path: string; line?: number; n: number } | null>(null);
  const [workspace, setWorkspace] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [termH, setTermH] = useState(180);
  const [wsConnected, setWsConnected] = useState(true);
  const [col, setCol] = useState({ chat: false, sessions: false, files: false, editor: false, term: false });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const toggle = (k: keyof typeof col) => setCol((c) => ({ ...c, [k]: !c[k] }));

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
    { label: 'New chat', run: () => sendWS({ type: 'chat-new' }) },
    { label: 'Toggle watch mode', run: () => sendWS({ type: 'watch', enabled: !localStorage.getItem('watch') }), hint: 'via chat' },
  ];

  useEffect(() => {
    fetch('/api/workspace').then((r) => r.json()).then((j) => setWorkspace(j.path)).catch(() => {});
    return onWSStatus(setWsConnected);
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
          <button className="icon-btn topbar-gear" onClick={() => setSettingsOpen((v) => !v)} title="API keys & settings">⚙</button>
          <span className={`ws-dot ${wsConnected ? 'on' : 'off'}`} title={wsConnected ? 'connected' : 'reconnecting…'} />
        </span>
        {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} />}
        {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      </div>
      <div className="main">
        <div
          className="chat-wrap"
          style={col.chat ? { width: col.sessions ? 'auto' : 220, minWidth: 0 } : undefined}
        >
          {col.sessions ? (
            <CollapseStrip vertical label="Chats" onExpand={() => toggle('sessions')} />
          ) : (
            <ErrorBoundary name="sessions"><SessionList onCollapse={() => toggle('sessions')} /></ErrorBoundary>
          )}
          {col.chat ? (
            <CollapseStrip vertical label="Chat" onExpand={() => toggle('chat')} />
          ) : (
            <ErrorBoundary name="chat"><ChatPanel onCollapse={() => toggle('chat')} /></ErrorBoundary>
          )}
        </div>
        <div className="center-col">
          <div className={`center-top${col.editor ? ' solo-files' : ''}`}>
            {col.files ? (
              <CollapseStrip vertical label="Files" onExpand={() => toggle('files')} />
            ) : (
              <ErrorBoundary name="explorer"><FileTree onOpen={openFile} workspace={workspace} fill={col.editor} onCollapse={() => toggle('files')} /></ErrorBoundary>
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
            <ErrorBoundary name="terminal"><TerminalPanel key={workspace} height={termH} onCollapse={() => toggle('term')} /></ErrorBoundary>
          )}
        </div>
      </div>
    </div>
  );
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
