import { useEffect, useRef, useState } from 'react';

interface KeyEntry { name: string; masked: string }

const PROVIDERS = [
  { label: 'Custom', env: '' },
  { label: 'OpenAI', env: 'OPENAI_API_KEY' },
  { label: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
  { label: 'Google Gemini', env: 'GEMINI_API_KEY' },
  { label: 'Groq', env: 'GROQ_API_KEY' },
  { label: 'Mistral', env: 'MISTRAL_API_KEY' },
  { label: 'xAI (Grok)', env: 'XAI_API_KEY' },
  { label: 'DeepSeek', env: 'DEEPSEEK_API_KEY' },
  { label: 'OpenRouter', env: 'OPENROUTER_API_KEY' },
  { label: 'Together AI', env: 'TOGETHER_API_KEY' },
  { label: 'Cohere', env: 'COHERE_API_KEY' },
  { label: 'Hugging Face', env: 'HF_TOKEN' },
  { label: 'GitHub', env: 'GITHUB_TOKEN' },
];

export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [keys, setKeys] = useState<KeyEntry[]>([]);
  const [provider, setProvider] = useState('Custom');
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [restarting, setRestarting] = useState(false);
  const [restartMsg, setRestartMsg] = useState('');

  const load = () => fetch('/api/keys').then((r) => r.json()).then(setKeys).catch(() => {});
  useEffect(() => { load(); }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [onClose]);

  const pickProvider = (label: string) => {
    setProvider(label);
    const p = PROVIDERS.find((x) => x.label === label);
    if (p?.env) setName(p.env);
  };

  const add = async () => {
    setError('');
    const r = await fetch('/api/keys', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.trim(), value }),
    });
    const j = await r.json();
    if (j.ok) { setName(''); setValue(''); setProvider('Custom'); load(); }
    else setError(j.error || 'failed');
  };

  const del = async (n: string) => {
    await fetch(`/api/keys/${encodeURIComponent(n)}`, { method: 'DELETE' });
    load();
  };

  const restartAgent = async () => {
    setRestarting(true);
    setRestartMsg('');
    try {
      const r = await fetch('/api/agent/restart', { method: 'POST' });
      const j = await r.json();
      setRestartMsg(j.ok ? 'agent restarted' : (j.error || 'restart failed'));
    } catch (e: any) {
      setRestartMsg(String(e?.message || e));
    }
    setRestarting(false);
  };

  return (
    <div className="settings-pop" ref={ref}>
      <div className="settings-title">API Keys</div>
      <div className="settings-hint">Stored locally on the server and injected into the agent environment. Restart the agent to apply new keys.</div>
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
        <select
          className="key-input key-provider"
          value={provider}
          onChange={(e) => pickProvider(e.target.value)}
        >
          {PROVIDERS.map((p) => <option key={p.label} value={p.label}>{p.label}</option>)}
        </select>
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
      <div className="settings-agent">
        <span className="settings-agent-label">Agent</span>
        <button className="key-add agent-restart" onClick={restartAgent} disabled={restarting}>
          {restarting ? 'Restarting…' : 'Restart agent'}
        </button>
        {restartMsg && <span className="agent-msg">{restartMsg}</span>}
      </div>
    </div>
  );
}
