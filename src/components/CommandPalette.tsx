import { useEffect, useMemo, useRef, useState } from 'react';

export interface Cmd { label: string; hint?: string; run: () => void }

export default function CommandPalette({ commands, onClose }: { commands: Cmd[]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => { setSel(0); }, [q]);

  const filtered = useMemo(
    () => commands.filter((c) => c.label.toLowerCase().includes(q.trim().toLowerCase())),
    [commands, q],
  );

  const pick = (c?: Cmd) => { if (c) { onClose(); c.run(); } };

  return (
    <div className="palette-overlay" onClick={onClose}>
      <div className="palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Type a command…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            const n = Math.max(filtered.length, 1);
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((i) => (i + 1) % n); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((i) => (i - 1 + n) % n); }
            else if (e.key === 'Enter') { e.preventDefault(); pick(filtered[sel]); }
            else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
          }}
        />
        <div className="palette-list">
          {filtered.map((c, i) => (
            <div
              key={c.label}
              className={`palette-item${i === sel ? ' sel' : ''}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => pick(c)}
            >
              <span>{c.label}</span>
              {c.hint && <span className="palette-hint">{c.hint}</span>}
            </div>
          ))}
          {filtered.length === 0 && <div className="tree-empty">no commands</div>}
        </div>
      </div>
    </div>
  );
}
