import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { sendWS, subscribeWS } from '../socket';

export default function TerminalPanel({ height, onCollapse }: { height: number; onCollapse?: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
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
    term.loadAddon(fit);
    term.open(ref.current!);
    fit.fit();
    termRef.current = term;

    sendWS({ type: 'term-create' });
    let myId = '';
    const off = subscribeWS((msg) => {
      if (msg.type === 'term-created') myId = msg.id;
      else if (msg.type === 'term-out' && msg.id === myId) term.write(msg.data);
      else if (msg.type === 'term-exit' && msg.id === myId) term.write('\r\n[process exited]\r\n');
    });

    term.onResize(({ cols, rows }) => sendWS({ type: 'term-resize', id: myId, cols, rows }));
    const dataSub = term.onData((d) => sendWS({ type: 'term-in', id: myId, data: d }));
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(ref.current!);
    return () => {
      try { off(); } catch (e) { console.warn('ws unsub failed', e); }
      try { dataSub.dispose(); } catch (e) { console.warn('dataSub dispose failed', e); }
      try { ro.disconnect(); } catch (e) { console.warn('ro disconnect failed', e); }
      try { term.dispose(); } catch (e) { console.warn('term dispose failed', e); }
      sendWS({ type: 'term-kill', id: myId });
    };
  }, []);

  return (
    <div className="terminal-panel" style={{ height }}>
      <div className="term-header">
        <span className="term-title"><span className="term-dots"><i /><i /><i /></span>Terminal</span>
        {onCollapse && <button className="term-collapse" onClick={onCollapse} title="Hide terminal">–</button>}
      </div>
      <div ref={ref} className="terminal-inner" />
    </div>
  );
}
