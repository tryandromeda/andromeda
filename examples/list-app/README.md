# Lists

A GitHub-Gist-meets-lists app built on [Persei](https://github.com/tryandromeda/persei).

Users can create lists, fork someone else's list, edit their fork, and open a
pull request proposing changes back into the original — the reviewer picks
which changes to merge, item by item.

## Run it

```sh
andromeda run examples/list-app/server.tsx
```

Then open <http://127.0.0.1:8090/>. A SQLite file (`list-app.sqlite`) is
created next to this README on first run; delete it to start fresh. Islands and their browser dependencies are bundled automatically before the server starts. Restart the app after changing an island.

`server.tsx` resolves its own paths from `import.meta.url`, not the process's
working directory, so `cd examples/list-app && andromeda run server.tsx`
works exactly the same as running it by full path from the repo root — no
need to `cd` back and forth while iterating on it.

Environment variables: `PORT` (default `8090`), `SESSION_SECRET` (defaults to
a hardcoded dev value — set a real one outside local development).
