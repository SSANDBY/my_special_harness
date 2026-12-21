import { useEffect, useState } from 'react';
import { subscribeWS } from '../socket';
import { diffLineRanges } from './EditorArea';

interface Review { path: string; before: string; after: string }

const MAX_LINES = 400;

function changedSet(a: string, b: string): Set<number> {
  const s = new Set<number>();
  for (const r of diffLineRanges(a, b)) for (let k = r.start; k <= r.end; k++) s.add(k);
  return s;
}

function CodeBlock({ text, changed, tone }: { text: string; changed: Set<number>; tone: 'old' | 'new' }) {
  const lines = text.split('\n').slice(0, MAX_LINES);
  const truncated = text.split('\n').length > MAX_LINES;
  return (
    <div className={`rv-code rv-${tone}`}>
      {lines.map((l, i) => (
        <div key={i} className={changed.has(i + 1) ? 'rv-line-changed' : ''}>{l || ' '}</div>
      ))}
      {truncated && <div className="rv-trunc">… truncated</div>}
    </div>
  );
}

export default function ReviewPanel({ onClose }: { onClose: () => void }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () =>
    fetch('/api/reviews').then((r) => r.json()).then((j) => setReviews(j.reviews ?? [])).catch(() => {});

  useEffect(() => {
    load();
    const off = subscribeWS((m) => { if (m.type === 'reviews-changed') load(); });
    return off;
  }, []);

  const act = async (path: string, action: 'keep' | 'discard') => {
    setBusy(path);
    try {
      const r = await fetch(`/api/reviews/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }),
      });
      const j = await r.json();
      setReviews(j.reviews ?? []);
    } finally { setBusy(null); }
  };

  const actAll = async (action: 'keep' | 'discard') => {
    for (const r of [...reviews]) await act(r.path, action);
  };

  return (
    <div className="review-overlay" onClick={onClose}>
      <div className="review-modal" onClick={(e) => e.stopPropagation()}>
        <div className="review-head">
          <span className="review-title">Pending changes ({reviews.length})</span>
          <span className="review-head-btns">
            <button disabled={!reviews.length || !!busy} onClick={() => actAll('keep')}>Keep all</button>
            <button disabled={!reviews.length || !!busy} onClick={() => actAll('discard')}>Discard all</button>
            <button className="diff-close" onClick={onClose}>×</button>
          </span>
        </div>
        <div className="review-list">
          {reviews.length === 0 && <div className="tree-empty">no pending changes — files modified outside the editor will show up here</div>}
          {reviews.map((r) => {
            const newChanged = changedSet(r.before, r.after);
            const oldChanged = changedSet(r.after, r.before);
            return (
              <div key={r.path} className="review-item">
                <div className="review-item-head">
                  <span className="review-path" title={r.path}>{r.path}</span>
                  <span className="review-item-btns">
                    <button className="rv-keep" disabled={busy === r.path} onClick={() => act(r.path, 'keep')} title="Keep these changes">✓ Keep</button>
                    <button className="rv-discard" disabled={busy === r.path} onClick={() => act(r.path, 'discard')} title="Revert to previous content">✕ Discard</button>
                  </span>
                </div>
                <div className="review-blocks">
                  <div className="rv-block rv-old">
                    <div className="rv-tag">before</div>
                    <CodeBlock text={r.before} changed={oldChanged} tone="old" />
                  </div>
                  <div className="rv-block rv-new">
                    <div className="rv-tag">after</div>
                    <CodeBlock text={r.after} changed={newChanged} tone="new" />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
