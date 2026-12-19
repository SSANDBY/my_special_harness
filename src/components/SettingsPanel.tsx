import { useEffect, useRef, useState } from 'react';

interface KeyEntry { name: string; masked: string }

export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [keys, setKeys] = useState<KeyEntry[]>([]);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');

  const load = () => fetch('/api/keys').then((r) => r.json()).then(setKeys).catch(() => {});
  useEffect(() => { load(); }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const add = async () => {
    setError('');
    const r = await fetch('/api/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), value }),
    });
    const j = await r.json();
    if (j.ok) { setName(''); setValue(''); load(); }
    else setError(j.error || 'failed');
  };

  const del = async (n: string) => {
    await fetch(`/api/keys/${encodeURIComponent(n)}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="settings-pop" ref={ref}>
      <div className="settings-title">API Keys</div>
      <div className="settings-hint">Stored locally on the server and injected into the agent environment. Names must be env-style (e.g. OPENAI_API_KEY).</div>
      <div className="settings-list">
        {keys.length === 0 && <div className="tree-empty">no keys configured</div>}
        {keys.map((k) => (
          <div key={k.name} className="key-row">
            <span className="key-name">{k.name}</span>
            <span className="key-masked">{k.masked}</span>
            <button className="key-del" title="Remove key" onClick={() => del(k.name)}>×</button>
          </div>
        ))}
      </div>
      <div className="key-form">
        <input
          className="key-input"
          placeholder="NAME (e.g. OPENAI_API_KEY)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          spellCheck={false}
        />
        <input
          className="key-input"
          type="password"
          placeholder="API key value"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
          spellCheck={false}
        />
        {error && <div className="key-error">{error}</div>}
        <button className="key-add" onClick={add} disabled={!name.trim() || !value.trim()}>Add key</button>
      </div>
    </div>
  );
}
