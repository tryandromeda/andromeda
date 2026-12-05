import { renderToString } from "react-dom/server";
import {
  BoardContext,
  BoardPage,
  type InitialData,
  type Task,
  type TaskStatus,
} from "./components.tsx";

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);
const VALID_STATUSES = new Set<TaskStatus>(["todo", "doing", "done"]);

const db = new Database(":memory:");
db.exec(`
  CREATE TABLE tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'todo',
    created_at INTEGER NOT NULL
  )
`);

const insertTask = db.prepare(
  "INSERT INTO tasks (title, status, created_at) VALUES (?, ?, ?)",
);
const listTasksStmt = db.prepare(
  "SELECT id, title, status, created_at FROM tasks ORDER BY id DESC",
);
const updateTaskStmt = db.prepare("UPDATE tasks SET status = ? WHERE id = ?");
const deleteTaskStmt = db.prepare("DELETE FROM tasks WHERE id = ?");

insertTask.run("Server-render React 19 on Andromeda", "done", Date.now() - 60_000);
insertTask.run("Hydrate client with react-dom/client", "doing", Date.now() - 30_000);
insertTask.run("Sync updates across tabs over WebSockets", "todo", Date.now());

function allTasks(): Task[] {
  return listTasksStmt.all() as unknown as Task[];
}

const sockets = new Set<WebSocket>();

function broadcastSync(): void {
  const payload = JSON.stringify({ type: "sync", tasks: allTasks() });
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

function renderHome(): Response {
  const initialData: InitialData = {
    boardName: "Andromeda React Board",
    tasks: allTasks(),
  };
  const html = renderToString(
    <BoardContext.Provider value={{ boardName: initialData.boardName }}>
      <BoardPage initialData={initialData} />
    </BoardContext.Provider>,
  );
  return new Response(`<!doctype html>${html}`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function servePublicJs(filename: string): Response {
  try {
    const code = Andromeda.readTextFileSync(`${HERE}public/${filename}`);
    return new Response(code, {
      headers: { "content-type": "application/javascript; charset=utf-8" },
    });
  } catch {
    return new Response("Not found (run andromeda bundle first)", { status: 404 });
  }
}

const port = Number(Andromeda.env.get("PORT") ?? 8001);

Andromeda.serve({
  port,
  onListen: ({ hostname, port }) => {
    console.log(`React board running at http://${hostname}:${port}`);
  },
  handler: async (req) => {
    const { pathname } = new URL(req.url);

    if (pathname === "/ws") {
      const { socket, response } = Andromeda.upgradeWebSocket(req);
      socket.onopen = () => sockets.add(socket);
      socket.onclose = () => sockets.delete(socket);
      socket.onerror = () => sockets.delete(socket);
      return response;
    }

    if (pathname === "/public/client.js") return servePublicJs("client.js");
    if (pathname === "/public/components.js") return servePublicJs("components.js");
    if (pathname === "/" && req.method === "GET") return renderHome();
    if (pathname === "/api/tasks" && req.method === "GET") {
      return Response.json({ tasks: allTasks() });
    }

    if (pathname === "/api/tasks" && req.method === "POST") {
      const body = await req.json() as { title?: string };
      const title = String(body.title ?? "").trim();
      if (!title || title.length > 120) {
        return Response.json({ error: "Title must be 1 to 120 characters." }, { status: 400 });
      }
      insertTask.run(title, "todo", Date.now());
      broadcastSync();
      return Response.json({ tasks: allTasks() }, { status: 201 });
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/(\d+)$/);
    if (taskMatch) {
      const id = Number(taskMatch[1]);
      if (req.method === "PATCH") {
        const body = await req.json() as { status?: TaskStatus };
        if (!body.status || !VALID_STATUSES.has(body.status)) {
          return Response.json({ error: "Invalid status." }, { status: 400 });
        }
        updateTaskStmt.run(body.status, id);
        broadcastSync();
        return Response.json({ tasks: allTasks() });
      }
      if (req.method === "DELETE") {
        deleteTaskStmt.run(id);
        broadcastSync();
        return Response.json({ tasks: allTasks() });
      }
    }

    return new Response("Not Found", { status: 404 });
  },
});
