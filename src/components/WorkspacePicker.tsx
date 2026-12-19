import { useEffect, useRef, useState } from 'react';

interface DirList { path: string; parent: string | null; dirs: string[] }

export default function WorkspacePicker({ current, onPick, onClose }: {
  current: string;
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [dir, setDir] = useState(current);
  const [listing, setListing] = useState<DirList | null>(null);
  const [manual, setManual] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  const load = (p: string) => {
    fetch(`/api/fs-list?path=${encodeURIComponent(p)}`)
      .then((r) => r.json())
      .then((j) => { if (!j.error) { setListing(j); setDir(j.path); } })
      .catch(() => {});
  };

  useEffect(() => { load(current); }, []);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [onClose]);

  return (
    <div className="ws-picker" ref={ref}>
      <div className="ws-picker-path">
        <button onClick={() => listing?.parent && load(listing.parent)} disabled={!listing?.parent}>↑</button>
        <span title={dir}>{dir}</span>
      </div>
      <div className="ws-picker-dirs">
        {(listing?.dirs || []).map((d) => (
          <div key={d} className="ws-dir" onClick={() => load(`${listing!.path}/${d}`)}>{d}/</div>
        ))}
        {listing && listing.dirs.length === 0 && <div className="tree-empty">no subdirectories</div>}
      </div>
      <div className="ws-picker-actions">
        <input
          placeholder="or paste a path…"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && manual.trim()) onPick(manual.trim()); }}
        />
        <button onClick={() => onPick(dir)}>Open</button>
        <button onClick={() => manual.trim() && onPick(manual.trim())} disabled={!manual.trim()}>Use path</button>
      </div>
    </div>
  );
}
