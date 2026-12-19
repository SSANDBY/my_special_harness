# Ultimate Harness

A web IDE that wraps a persistent `devin acp` agent session — chat, file explorer, Monaco editor, and a real PTY terminal in one UI.

## Stack

- **Frontend**: Vite + React + TypeScript, Monaco Editor, xterm.js
- **Backend**: Express + WebSocket (`server.mjs`), `node-pty` terminals, chokidar file watching
- **Agent**: persistent `devin acp` process with ACP session management, multi-chat, watch mode (auto-reviews your edits), and session history via Devin's native store

## Run

```bash
npm install
node server.mjs   # backend on :8787
npm run dev       # frontend on :5173
```

Environment: `PORT` (default 8787), `WORKSPACE` (default `./workspace`).
