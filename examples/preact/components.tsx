/** @jsxImportSource preact */
import { createContext } from "preact";
import type { ComponentChildren } from "preact";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "preact/hooks";

export type Message = {
  id: number;
  name: string;
  body: string;
  created_at: number;
};

export type FormState = {
  error?: string;
  name?: string;
  body?: string;
};

export type InitialData = {
  siteName: string;
  now: number;
  messages: Message[];
  form?: FormState;
};

export const Site = createContext({ name: "Guestbook", now: Date.now() });

const IMPORT_MAP = JSON.stringify({
  imports: {
    preact: "https://esm.sh/preact@10.29.8",
    "preact/": "https://esm.sh/preact@10.29.8/",
  },
});

function timeAgo(then: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}

function Layout(
  { title, initialData, children }: {
    title: string;
    initialData?: InitialData;
    children: ComponentChildren;
  },
) {
  const site = useContext(Site);
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${title} | ${site.name}`}</title>
        <style>{STYLES}</style>
        {initialData && (
          <script
            type="importmap"
            dangerouslySetInnerHTML={{ __html: IMPORT_MAP }}
          />
        )}
      </head>
      <body>
        <main>
          <h1>{site.name}</h1>
          {initialData ? <div id="app">{children}</div> : children}
        </main>
        <footer>
          Rendered and hydrated by Preact on Andromeda. Also available as{" "}
          <a href="/messages.json">JSON</a>.
        </footer>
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

function Stats({ messages, filteredCount }: { messages: Message[]; filteredCount: number; }) {
  const authors = useMemo(
    () => new Set(messages.map((message) => message.name)).size,
    [messages],
  );
  return (
    <p class="stats">
      {messages.length} {messages.length === 1 ? "message" : "messages"} from{" "}
      {authors} {authors === 1 ? "person" : "people"}
      {filteredCount !== messages.length ? ` (showing ${filteredCount})` : ""}
    </p>
  );
}

function MessageList({ messages, now }: { messages: Message[]; now: number; }) {
  if (messages.length === 0) return <p>No messages match.</p>;
  return (
    <ul class="messages">
      {messages.map((message) => (
        <li key={message.id}>
          <strong>{message.name}</strong>
          <time>{timeAgo(message.created_at, now)}</time>
          <p>{message.body}</p>
        </li>
      ))}
    </ul>
  );
}

export function GuestbookApp(
  { initialMessages, initialForm = {} }: {
    initialMessages: Message[];
    initialForm?: FormState;
  },
) {
  const site = useContext(Site);
  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [name, setName] = useState(initialForm.name ?? "");
  const [body, setBody] = useState(initialForm.body ?? "");
  const [error, setError] = useState(initialForm.error ?? "");
  const [filter, setFilter] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [liveStatus, setLiveStatus] = useState("connecting");
  const [now, setNow] = useState(site.now);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Keep relative timestamps fresh and subscribe to live WebSocket broadcasts in the browser.
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 10_000);

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.onopen = () => setLiveStatus("live");
    ws.onclose = () => setLiveStatus("offline");
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string; message?: Message };
        if (msg.type === "message" && msg.message) {
          const incoming = msg.message;
          setMessages((prev) =>
            prev.some((m) => m.id === incoming.id) ? prev : [incoming, ...prev]
          );
          setNow(Date.now());
        }
      } catch {
        // Ignore malformed socket frames.
      }
    };

    return () => {
      clearInterval(tick);
      ws.close();
    };
  }, []);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return messages;
    return messages.filter(
      (m) => m.name.toLowerCase().includes(q) || m.body.toLowerCase().includes(q),
    );
  }, [messages, filter]);

  const handleSubmit = useCallback(async (e: Event) => {
    e.preventDefault();
    if (submitting) return;
    setError("");
    setSubmitting(true);
    try {
      const res = await fetch("/api/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, body }),
      });
      const data = await res.json() as { message?: Message; error?: string };
      if (!res.ok || !data.message) {
        setError(data.error ?? "Could not post message.");
        return;
      }
      const created = data.message;
      setMessages((prev) =>
        prev.some((m) => m.id === created.id) ? prev : [created, ...prev]
      );
      setBody("");
      setNow(Date.now());
      bodyRef.current?.focus();
    } catch {
      setError("Network error while posting message.");
    } finally {
      setSubmitting(false);
    }
  }, [name, body, submitting]);

  return (
    <>
      <form method="post" action="/" onSubmit={handleSubmit}>
        {error && <p class="error">{error}</p>}
        <label>
          Name
          <input
            name="name"
            value={name}
            onInput={(e) => setName((e.currentTarget as HTMLInputElement).value)}
            maxLength={40}
            required
          />
        </label>
        <label>
          Message
          <textarea
            ref={bodyRef}
            name="body"
            value={body}
            onInput={(e) => setBody((e.currentTarget as HTMLTextAreaElement).value)}
            maxLength={280}
            rows={3}
            required
          />
        </label>
        <button type="submit" disabled={submitting}>
          {submitting ? "Signing..." : "Sign the guestbook"}
        </button>
      </form>

      <div class="toolbar">
        <input
          class="search"
          type="search"
          placeholder="Filter messages..."
          value={filter}
          onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)}
        />
        <span class={`badge badge-${liveStatus}`}>{liveStatus}</span>
      </div>

      <Stats messages={messages} filteredCount={filtered.length} />
      <MessageList messages={filtered} now={now} />
    </>
  );
}

export function GuestbookPage(
  { initialData }: { initialData: InitialData; },
) {
  return (
    <Layout title="Home" initialData={initialData}>
      <GuestbookApp
        initialMessages={initialData.messages}
        initialForm={initialData.form}
      />
    </Layout>
  );
}

export function NotFoundPage({ path }: { path: string; }) {
  return (
    <Layout title="Not found">
      <p>
        Nothing lives at <code>{path}</code>. <a href="/">Go back home</a>.
      </p>
    </Layout>
  );
}

const STYLES = `
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; color: #222; }
  form { display: grid; gap: .75rem; margin-bottom: 1.5rem; }
  label { display: grid; gap: .25rem; font-weight: 600; }
  input, textarea { font: inherit; padding: .5rem; border: 1px solid #ccc; border-radius: 6px; }
  button { font: inherit; padding: .6rem; border: 0; border-radius: 6px; background: #673ab8; color: white; cursor: pointer; }
  button:disabled { opacity: .6; cursor: default; }
  .toolbar { display: flex; gap: .75rem; align-items: center; margin-bottom: .5rem; }
  .search { flex: 1; }
  .badge { font-size: .75rem; font-weight: 600; padding: .2rem .55rem; border-radius: 999px; text-transform: uppercase; background: #eee; color: #555; }
  .badge-live { background: #e6f6ec; color: #146c43; }
  .badge-offline { background: #fdecea; color: #b00020; }
  .error { color: #b00020; margin: 0; }
  .stats { color: #666; }
  .messages { list-style: none; padding: 0; }
  .messages li { border-top: 1px solid #eee; padding: .75rem 0; }
  .messages time { color: #888; margin-left: .5rem; font-size: .875rem; }
  .messages p { margin: .25rem 0 0; white-space: pre-wrap; }
  footer { margin-top: 2rem; color: #888; font-size: .875rem; }
`;
