/** @jsxImportSource react */
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

export type TaskStatus = "todo" | "doing" | "done";

export interface Task {
  id: number;
  title: string;
  status: TaskStatus;
  created_at: number;
}

export interface InitialData {
  boardName: string;
  tasks: Task[];
}

export const BoardContext = createContext({ boardName: "Andromeda Board" });

const COLUMNS: Array<{ key: TaskStatus; label: string }> = [
  { key: "todo", label: "To Do" },
  { key: "doing", label: "In Progress" },
  { key: "done", label: "Done" },
];

const IMPORT_MAP = JSON.stringify({
  imports: {
    react: "https://esm.sh/react@19.1.0",
    "react/": "https://esm.sh/react@19.1.0/",
    "react-dom/client": "https://esm.sh/react-dom@19.1.0/client?deps=react@19.1.0",
  },
});

function Layout(
  { title, initialData, children }: {
    title: string;
    initialData?: InitialData;
    children: ReactNode;
  },
) {
  const { boardName } = useContext(BoardContext);
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${title} | ${boardName}`}</title>
        <style>{STYLES}</style>
        {initialData && (
          <script
            type="importmap"
            dangerouslySetInnerHTML={{ __html: IMPORT_MAP }}
          />
        )}
      </head>
      <body>
        <main className="page">
          {initialData ? <div id="app">{children}</div> : children}
        </main>
        {initialData && (
          <>
            <script
              id="__INITIAL_DATA__"
              type="application/json"
              dangerouslySetInnerHTML={{
                __html: JSON.stringify(initialData).replace(/</g, "\\u003c"),
              }}
            />
            <script type="module" src="/public/client.js" />
          </>
        )}
      </body>
    </html>
  );
}

export function BoardApp({ initialTasks }: { initialTasks: Task[] }) {
  const { boardName } = useContext(BoardContext);
  const [tasks, setTasks] = useState<Task[]>(initialTasks);
  const [title, setTitle] = useState("");
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [liveStatus, setLiveStatus] = useState<"connecting" | "live" | "offline">("connecting");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let closed = false;
    let ws: WebSocket | null = null;
    let timer: number | null = null;

    const connectWs = () => {
      if (closed) return;
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${location.host}/ws`);
      ws.onopen = () => setLiveStatus("live");
      ws.onclose = () => {
        setLiveStatus("offline");
        if (!closed) {
          timer = window.setTimeout(connectWs, 1500);
        }
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as { type?: string; tasks?: Task[] };
          if (msg.type === "sync" && Array.isArray(msg.tasks)) {
            setTasks(msg.tasks);
          }
        } catch {
          // Ignore malformed frames.
        }
      };
    };

    connectWs();
    return () => {
      closed = true;
      if (timer !== null) window.clearTimeout(timer);
      ws?.close();
    };
  }, []);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter((t) => t.title.toLowerCase().includes(q));
  }, [tasks, filter]);

  const progress = useMemo(() => {
    if (tasks.length === 0) return 0;
    const done = tasks.filter((t) => t.status === "done").length;
    return Math.round((done / tasks.length) * 100);
  }, [tasks]);

  const addTask = useCallback(async (e: { preventDefault(): void }) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed || submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      const data = await res.json() as { tasks?: Task[]; error?: string };
      if (!res.ok || !data.tasks) {
        setError(data.error ?? "Failed to create task.");
        return;
      }
      setTasks(data.tasks);
      setTitle("");
      inputRef.current?.focus();
    } catch {
      setError("Network error while creating task.");
    } finally {
      setSubmitting(false);
    }
  }, [title, submitting]);

  const moveTask = useCallback(async (id: number, status: TaskStatus) => {
    const res = await fetch(`/api/tasks/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      const data = await res.json() as { tasks: Task[] };
      setTasks(data.tasks);
    }
  }, []);

  const deleteTask = useCallback(async (id: number) => {
    const res = await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    if (res.ok) {
      const data = await res.json() as { tasks: Task[] };
      setTasks(data.tasks);
    }
  }, []);

  return (
    <>
      <header className="topbar">
        <div>
          <h1>{boardName}</h1>
          <p className="subtitle">
            React 19 SSR + hydrateRoot + live WebSocket sync on Andromeda ({progress}% complete)
          </p>
        </div>
        <span className={`badge badge-${liveStatus}`}>{liveStatus}</span>
      </header>

      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${progress}%` }} />
      </div>

      <div className="controls">
        <form className="add-form" onSubmit={addTask}>
          <input
            ref={inputRef}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Add a task..."
            maxLength={120}
          />
          <button type="submit" disabled={submitting}>
            {submitting ? "Adding..." : "Add"}
          </button>
        </form>
        <input
          className="filter-input"
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter tasks..."
        />
      </div>

      {error ? <p className="error">{error}</p> : null}

      <section className="columns">
        {COLUMNS.map((col, colIndex) => {
          const items = filtered.filter((t) => t.status === col.key);
          return (
            <div className="column" key={col.key}>
              <div className="column-head">
                <h2>{col.label}</h2>
                <span className="count">{items.length}</span>
              </div>
              <ul className="cards">
                {items.length === 0 ?
                  <li className="empty">No tasks</li> :
                  items.map((task) => (
                    <li className="card" key={task.id}>
                      <span className="card-title">{task.title}</span>
                      <div className="card-actions">
                        {colIndex > 0 ?
                          (
                            <button
                              type="button"
                              className="btn-ghost"
                              onClick={() => moveTask(task.id, COLUMNS[colIndex - 1].key)}
                            >
                              &larr;
                            </button>
                          ) :
                          null}
                        {colIndex < COLUMNS.length - 1 ?
                          (
                            <button
                              type="button"
                              className="btn-ghost"
                              onClick={() => moveTask(task.id, COLUMNS[colIndex + 1].key)}
                            >
                              &rarr;
                            </button>
                          ) :
                          null}
                        <button
                          type="button"
                          className="btn-ghost btn-del"
                          onClick={() => deleteTask(task.id)}
                        >
                          &times;
                        </button>
                      </div>
                    </li>
                  ))}
              </ul>
            </div>
          );
        })}
      </section>
    </>
  );
}

export function BoardPage({ initialData }: { initialData: InitialData }) {
  return (
    <Layout title="Board" initialData={initialData}>
      <BoardApp initialTasks={initialData.tasks} />
    </Layout>
  );
}

const STYLES = `
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0f1117; color: #e6e9f2; }
  .page { max-width: 64rem; margin: 0 auto; padding: 2rem 1.25rem; }
  .topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
  .topbar h1 { margin: 0; font-size: 1.5rem; }
  .subtitle { margin: 0.2rem 0 0; color: #8c95aa; font-size: 0.9rem; }
  .badge { font-size: 0.75rem; font-weight: 700; text-transform: uppercase; padding: 0.25rem 0.65rem; border-radius: 999px; background: #232838; color: #9aa4bc; }
  .badge-live { background: rgba(158, 206, 106, 0.16); color: #9ece6a; }
  .badge-offline { background: rgba(247, 118, 142, 0.16); color: #f7768e; }
  .progress-track { height: 6px; background: #1e2230; border-radius: 999px; overflow: hidden; margin-bottom: 1.25rem; }
  .progress-fill { height: 100%; background: #7aa2f7; transition: width 0.2s ease; }
  .controls { display: flex; gap: 0.75rem; flex-wrap: wrap; margin-bottom: 1.25rem; }
  .add-form { display: flex; gap: 0.5rem; flex: 2; min-width: 240px; }
  .filter-input { flex: 1; min-width: 180px; }
  input { background: #171a24; border: 1px solid #2b3144; border-radius: 8px; color: #e6e9f2; padding: 0.55rem 0.75rem; font: inherit; width: 100%; }
  input:focus { outline: none; border-color: #7aa2f7; }
  button { font: inherit; border: 1px solid #2b3144; border-radius: 8px; padding: 0.5rem 0.95rem; background: #7aa2f7; color: #0f1117; font-weight: 600; cursor: pointer; }
  button:disabled { opacity: 0.6; cursor: default; }
  .error { color: #f7768e; margin: 0 0 1rem; }
  .columns { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1rem; }
  @media (max-width: 720px) { .columns { grid-template-columns: 1fr; } }
  .column { background: #171a24; border: 1px solid #252a3a; border-radius: 12px; padding: 1rem; }
  .column-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.75rem; }
  .column-head h2 { margin: 0; font-size: 0.95rem; color: #b7c0d6; }
  .count { font-size: 0.8rem; color: #8c95aa; background: #222737; padding: 0.1rem 0.5rem; border-radius: 999px; }
  .cards { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
  .card { background: #1e2230; border: 1px solid #2d3347; border-radius: 8px; padding: 0.65rem 0.75rem; display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; }
  .card-title { word-break: break-word; }
  .card-actions { display: flex; gap: 0.25rem; flex-shrink: 0; }
  .btn-ghost { background: transparent; color: #b7c0d6; border-color: #323952; padding: 0.2rem 0.45rem; font-size: 0.85rem; }
  .btn-ghost:hover { border-color: #7aa2f7; color: #fff; }
  .btn-del:hover { border-color: #f7768e; color: #f7768e; }
  .empty { color: #677089; font-size: 0.85rem; padding: 0.5rem 0; }
`;
