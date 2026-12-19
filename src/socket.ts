type Handler = (msg: any) => void;
type StatusHandler = (connected: boolean) => void;

// Keep socket state on globalThis so Vite HMR / module re-evaluation
// can never create duplicate connections or subscriptions.
const g = globalThis as any;
if (!g.__devinIdeWs) {
  g.__devinIdeWs = {
    ws: null as WebSocket | null,
    handlers: new Set<Handler>(),
    statusHandlers: new Set<StatusHandler>(),
    queue: [] as any[],
  };
}
const store = g.__devinIdeWs as {
  ws: WebSocket | null;
  handlers: Set<Handler>;
  statusHandlers: Set<StatusHandler>;
  queue: any[];
};

function connect() {
  if (store.ws && store.ws.readyState !== WebSocket.CLOSED) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  store.ws = ws;
  ws.onopen = () => {
    store.statusHandlers.forEach((h) => h(true));
    while (store.queue.length) ws.send(JSON.stringify(store.queue.shift()));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    for (const h of store.handlers) h(msg);
  };
  ws.onclose = () => {
    if (store.ws === ws) store.ws = null;
    store.statusHandlers.forEach((h) => h(false));
    setTimeout(connect, 1000);
  };
}

connect();

export function subscribeWS(h: Handler): () => void {
  store.handlers.add(h);
  return () => { store.handlers.delete(h); };
}

export function onWSStatus(h: StatusHandler): () => void {
  store.statusHandlers.add(h);
  return () => { store.statusHandlers.delete(h); };
}

export function sendWS(msg: any) {
  if (store.ws && store.ws.readyState === WebSocket.OPEN) store.ws.send(JSON.stringify(msg));
  else store.queue.push(msg);
}
