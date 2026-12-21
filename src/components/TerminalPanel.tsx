import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { sendWS, subscribeWS } from '../socket';

interface TermTab { id: number; label: string }

export default function TerminalPanel({ height, workspace, onCollapse }: { height: number; workspace?: string; onCollapse?: () => void }) {
  const [tabs, setTabs] = useState<TermTab[]>([{ id: 1, label: 'Terminal 1' }]);
  const [active, setActive] = useState(1);
  const nextId = useRef(2);

  const addTab = () => {
    const id = nextId.current++;
    setTabs((t) => [...t, { id, label: `Terminal ${t.length + 1}` }]);
    setActive(id);
  };
  const closeTab = (id: number) => {
    setTabs((t) => {
      const next = t.filter((x) => x.id !== id);
      if (next.length === 0) next.push({ id: nextId.current++, label: 'Terminal 1' });
      return next;
    });
    setActive((a) => (a === id ? tabs.find((x) => x.id !== id)?.id ?? tabs[0].id : a));
  };

  const dirName = workspace ? workspace.split('/').filter(Boolean).pop() || workspace : '';

  return (
    <div className="terminal-panel" style={{ height }}>
      <div className="term-header">
        <span className="term-title">
          <span className="term-dots"><i /><i /><i /></span>
          Terminal{dirName ? <span className="term-path" title={workspace}>· {dirName}</span> : ''}
        </span>
        <span className="term-header-right">
          {onCollapse && <button className="term-collapse" onClick={onCollapse} title="Hide terminal">–</button>}
        </span>
      </div>
      {tabs.length > 1 && (
        <div className="term-tabs">
          {tabs.map((t) => (
            <div
              key={t.id}
              className={`term-tab${t.id === active ? ' on' : ''}`}
              onClick={() => setActive(t.id)}
            >
              {t.label}
              <span className="term-tab-close" onClick={(e) => { e.stopPropagation(); closeTab(t.id); }}>×</span>
            </div>
          ))}
          <button className="term-tab-add" onClick={addTab} title="New terminal">+</button>
        </div>
      )}
      {tabs.length === 1 && (
        <button className="term-tab-add term-tab-add-single" onClick={addTab} title="New terminal">+ terminal</button>
      )}
      <div className="terminal-inner">
        {tabs.map((t) => (
          <TermView key={t.id} hidden={t.id !== active} />
        ))}
      </div>
    </div>
  );
}

function TermView({ hidden }: { hidden: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const term = new Terminal({
      fontSize: 13.5, cursorBlink: true, cursorStyle: 'bar', cursorWidth: 2,
      fontFamily: "'Fira Code', 'JetBrains Mono', 'SF Mono', Menlo, Consolas, monospace",
      fontWeight: '400', fontWeightBold: '600',
      lineHeight: 1.35, letterSpacing: 0.3,
      scrollback: 10000,
      theme: {
        background: '#010409', foreground: '#e6edf3', cursor: '#5398ff',
        selectionBackground: '#1f6feb55', black: '#484f58', red: '#ff7b72',
        green: '#3fb950', yellow: '#d29922', blue: '#5398ff', magenta: '#bc8cff',
        cyan: '#39c5cf', white: '#b1bac4', brightBlack: '#6e7681', brightRed: '#ffa198',
        brightGreen: '#56d364', brightYellow: '#e3b341', brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff', brightCyan: '#56d4dd', brightWhite: '#f0f6fc',
      },
    });
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(ref.current!);
    termRef.current = term;
    if (ref.current!.offsetWidth > 0) fit.fit();
    term.write('Welcome to Ultimate Harness terminal\r\n');

    // unique request id so this view only claims its own PTY —
    // every tab shares the same socket and sees all term-created msgs
    const reqId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    sendWS({ type: 'term-create', reqId });
    let myId = '';
    const off = subscribeWS((msg) => {
      if (msg.type === 'term-created' && msg.reqId === reqId) myId = msg.id;
      else if (msg.type === 'term-out' && msg.id === myId) term.write(msg.data);
      else if (msg.type === 'term-exit' && msg.id === myId) term.write('\r\n[process exited]\r\n');
    });

    term.onResize(({ cols, rows }) => sendWS({ type: 'term-resize', id: myId, cols, rows }));
    const dataSub = term.onData((d) => sendWS({ type: 'term-in', id: myId, data: d }));
    const ro = new ResizeObserver(() => {
      if (ref.current && ref.current.offsetWidth > 0) fit.fit();
    });
    ro.observe(ref.current!);
    return () => {
      try { off(); } catch (e) { console.warn('ws unsub failed', e); }
      try { dataSub.dispose(); } catch (e) { console.warn('dataSub dispose failed', e); }
      try { ro.disconnect(); } catch (e) { console.warn('ro disconnect failed', e); }
      try { term.dispose(); } catch (e) { console.warn('term dispose failed', e); }
      termRef.current = null;
      sendWS({ type: 'term-kill', id: myId });
    };
  }, []);

  // refit when tab becomes visible again
  useEffect(() => {
    if (!hidden) requestAnimationFrame(() => {
      if (ref.current && ref.current.offsetWidth > 0) fitRef.current?.fit();
    });
  }, [hidden]);

  return (
    <div
      ref={ref}
      className="term-view"
      style={{ display: hidden ? 'none' : 'block' }}
      onMouseDown={() => { if (!hidden) termRef.current?.focus(); }}
    />
  );
}

