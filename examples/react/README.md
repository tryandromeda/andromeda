# React 19 Task Board

A full-stack collaborative task board rendered on the server with React 19 (`react-dom/server`), hydrated in the browser with `hydrateRoot` (`react-dom/client`), backed by SQLite, and synced live across tabs over `Andromeda.upgradeWebSocket`.

## Run it

```sh
cd examples/react
andromeda bundle components.tsx public/components.js
andromeda bundle client.tsx public/client.js
andromeda run server.tsx
```

Then open <http://localhost:8001>. Set `PORT` to use a different port.

## How it works

- `andromeda.json` sets `runtime.jsx_import_source` to `"react"` and maps `react`, `react/`, `react-dom/server`, and `react-dom/client` to `esm.sh`.
- `components.tsx` uses `useState`, `useEffect`, `useRef`, `useMemo`, `useCallback`, and `useContext` for live filtering, progress tracking, input focus, and WebSocket sync.
- `server.tsx` renders the initial HTML with `renderToString`, persists tasks in SQLite, serves the bundled client scripts, and broadcasts task updates to every open tab over `/ws`.
