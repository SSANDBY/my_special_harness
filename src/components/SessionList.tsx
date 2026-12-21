import { useEffect, useState } from 'react';
import { sendWS, subscribeWS } from '../socket';

interface ChatInfo { key: string; title: string; updatedAt: number }

const PIN_KEY = 'pinned-chats';

function loadPins(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(PIN_KEY) || '[]')); }
  catch { return new Set(); }
}

export default function SessionList({ width, onCollapse }: { width?: number; onCollapse?: () => void }) {
  const [chats, setChats] = useState<ChatInfo[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [pinned, setPinned] = useState<Set<string>>(loadPins);

  const togglePin = (key: string) => {
    setPinned((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key); else n.add(key);
      localStorage.setItem(PIN_KEY, JSON.stringify([...n]));
      return n;
    });
  };

  useEffect(() => {
    const unsub = subscribeWS((msg) => {
      if (msg.type === 'chat-list') {
        setChats(msg.chats ?? []);
        setActive(msg.active ?? null);
      }
    });
    sendWS({ type: 'chat-list-request' });
    return unsub;
  }, []);

  const sorted = [...chats].sort((a, b) =>
    Number(pinned.has(b.key)) - Number(pinned.has(a.key)) || b.updatedAt - a.updatedAt);

  return (
    <div className="session-list" style={width ? { width } : undefined}>
      <div className="session-list-header">
        <span>Chats</span>
        <button className="tree-act" title="New chat" onClick={() => sendWS({ type: 'chat-new' })}>+</button>
        {onCollapse && <button className="tree-act" title="Hide chats" onClick={onCollapse}>–</button>}
      </div>
      <div className="session-list-body">
        {sorted.length === 0 && <div className="tree-empty">no chats yet</div>}
        {sorted.map((c) => (
          <div
            key={c.key}
            className={`session-item ${c.key === active ? 'active' : ''} ${pinned.has(c.key) ? 'pinned' : ''}`}
            onClick={() => sendWS({ type: 'chat-switch', key: c.key })}
            onDoubleClick={() => setRenaming(c.key)}
            title={`${c.title} (double-click to rename)`}
          >
            {pinned.has(c.key) && <span className="pin-mark">◈</span>}
            {renaming === c.key ? (
              <input
                className="session-rename"
                defaultValue={c.title}
                autoFocus
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => { sendWS({ type: 'chat-rename', key: c.key, title: e.target.value }); setRenaming(null); }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') setRenaming(null);
                }}
              />
            ) : (
              <span className="session-title">{c.title}</span>
            )}
            <span className="session-actions">
              <button
                className={`session-pin${pinned.has(c.key) ? ' on' : ''}`}
                title={pinned.has(c.key) ? 'Unpin chat' : 'Pin chat'}
                onClick={(e) => { e.stopPropagation(); togglePin(c.key); }}
              >◈</button>
              <button
                className="session-del"
                title="Delete chat"
                onClick={(e) => { e.stopPropagation(); sendWS({ type: 'chat-delete', key: c.key }); }}
              >×</button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
