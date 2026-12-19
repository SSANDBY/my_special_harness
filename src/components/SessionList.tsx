import { useEffect, useState } from 'react';
import { sendWS, subscribeWS } from '../socket';

interface ChatInfo { key: string; title: string; updatedAt: number }

export default function SessionList({ width, onCollapse }: { width?: number; onCollapse?: () => void }) {
  const [chats, setChats] = useState<ChatInfo[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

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

  return (
    <div className="session-list" style={width ? { width } : undefined}>
      <div className="session-list-header">
        <span>Chats</span>
        <button className="tree-act" title="New chat" onClick={() => sendWS({ type: 'chat-new' })}>+</button>
        {onCollapse && <button className="tree-act" title="Hide chats" onClick={onCollapse}>–</button>}
      </div>
      <div className="session-list-body">
        {chats.length === 0 && <div className="tree-empty">no chats yet</div>}
        {chats.map((c) => (
          <div
            key={c.key}
            className={`session-item ${c.key === active ? 'active' : ''}`}
            onClick={() => sendWS({ type: 'chat-switch', key: c.key })}
            onDoubleClick={() => setRenaming(c.key)}
            title={`${c.title} (double-click to rename)`}
          >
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
            <button
              className="session-del"
              title="Delete chat"
              onClick={(e) => { e.stopPropagation(); sendWS({ type: 'chat-delete', key: c.key }); }}
            >×</button>
          </div>
        ))}
      </div>
    </div>
  );
}
