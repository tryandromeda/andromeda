import type { VNode } from "preact";
import { render } from "preact-render-to-string";
import {
  type FormState,
  GuestbookPage,
  type InitialData,
  type Message,
  NotFoundPage,
  Site,
} from "./components.tsx";

const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);

const db = new Database(":memory:");
db.exec(`
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )
`);
const insertMessage = db.prepare(
  "INSERT INTO messages (name, body, created_at) VALUES (?, ?, ?)",
);
const latestMessages = db.prepare(
  "SELECT id, name, body, created_at FROM messages ORDER BY id DESC LIMIT 50",
);
const getLastId = db.prepare("SELECT last_insert_rowid() AS id");

insertMessage.run("Andromeda", "Welcome! Leave a note below.", Date.now());

const sockets = new Set<WebSocket>();

function broadcastMessage(message: Message): void {
  const payload = JSON.stringify({ type: "message", message });
  for (const ws of sockets) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  }
}

function page(vnode: VNode, status = 200, now = Date.now()): Response {
  const html = render(
    <Site.Provider value={{ name: "Andromeda Guestbook", now }}>
      {vnode}
    </Site.Provider>,
  );
  return new Response(`<!doctype html>${html}`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function home(form?: FormState, status?: number): Response {
  const now = Date.now();
  const initialData: InitialData = {
    siteName: "Andromeda Guestbook",
    now,
    messages: latestMessages.all() as Message[],
    form,
  };
  return page(<GuestbookPage initialData={initialData} />, status, now);
}

function validateAndSave(name: string, body: string): { message?: Message; error?: string } {
  if (!name || !body) {
    return { error: "Please fill in both fields." };
  }
  if (name.length > 40 || body.length > 280) {
    return { error: "That's a bit long. Keep it short." };
  }
  const created_at = Date.now();
  insertMessage.run(name, body, created_at);
  const row = getLastId.get() as { id: number };
  const message: Message = { id: Number(row.id), name, body, created_at };
  broadcastMessage(message);
  return { message };
}

async function signGuestbookForm(req: Request): Promise<Response> {
  const data = await req.formData();
  const name = String(data.get("name") ?? "").trim();
  const body = String(data.get("body") ?? "").trim();
  const result = validateAndSave(name, body);
  if (result.error) {
    return home({ error: result.error, name, body }, 400);
  }
  return new Response(null, { status: 303, headers: { location: "/" } });
}

async function signGuestbookApi(req: Request): Promise<Response> {
  const data = await req.json() as { name?: string; body?: string };
  const name = String(data.name ?? "").trim();
  const body = String(data.body ?? "").trim();
  const result = validateAndSave(name, body);
  if (result.error) {
    return Response.json({ error: result.error }, { status: 400 });
  }
  return Response.json({ message: result.message }, { status: 201 });
}

function servePublicJs(filename: string): Response {
  const fullPath = `${HERE}public/${filename}`;
  try {
    const code = Andromeda.readTextFileSync(fullPath);
    return new Response(code, {
      headers: { "content-type": "application/javascript; charset=utf-8" },
    });
  } catch {
    return new Response("Not found (run andromeda bundle first)", { status: 404 });
  }
}

const port = Number(Andromeda.env.get("PORT") ?? 8000);

Andromeda.serve({
  port,
  onListen: ({ hostname, port }) => {
    console.log(`Guestbook running at http://${hostname}:${port}`);
  },
  handler: (req) => {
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
    if (pathname === "/" && req.method === "GET") return home();
    if (pathname === "/" && req.method === "POST") return signGuestbookForm(req);
    if (pathname === "/api/messages" && req.method === "POST") {
      return signGuestbookApi(req);
    }
    if (pathname === "/messages.json") {
      return Response.json(latestMessages.all());
    }
    return page(<NotFoundPage path={pathname} />, 404);
  },
});
