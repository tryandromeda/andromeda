# Preact guestbook

A full-stack guestbook rendered on the server and hydrated in the browser with [Preact](https://preactjs.com) and real Preact hooks (`useState`, `useEffect`, `useRef`, `useMemo`, `useCallback`, `useContext`). It uses `Andromeda.serve`, `Andromeda.upgradeWebSocket`, and the built-in SQLite `Database`.

```sh
cd examples/preact
andromeda bundle components.tsx public/components.js
andromeda bundle client.tsx public/client.js
andromeda run server.tsx
```

Then open <http://localhost:8000>. Set `PORT` to use a different port.

## How it's wired up

`andromeda.json` tells Andromeda to compile JSX against Preact on the server and maps packages to esm.sh:

- `runtime.jsx_import_source` makes every `.tsx` file import its JSX runtime from `preact/jsx-runtime`.
- `preact` and `preact/` cover `import ... from "preact"` and its subpaths, like `preact/hooks`.
- `preact-render-to-string` is pinned to the same Preact version with `?deps=`, so components and the renderer share one copy of Preact.

In the browser, `components.tsx` and `client.tsx` include `/** @jsxImportSource preact */` so `andromeda bundle` emits `preact/jsx-runtime` imports, and the rendered HTML includes a matching `<script type="importmap">` pointing `preact` and `preact/` to `esm.sh`. `client.tsx` hydrates the server-rendered `#app` container with `preact`'s `hydrate()`.

`components.tsx` uses `useContext` for site settings, `useState` for form state and live messages, `useMemo` for filtering and stats, `useCallback` for form submission, `useRef` to refocus the message box, and `useEffect` to connect to `/ws` (`Andromeda.upgradeWebSocket`) for live updates across browser tabs.
                               |
