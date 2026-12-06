// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { serve } from "andromeda:http";
import { env, version } from "andromeda:process";
import { Hono } from "https://esm.sh/hono@4";
import { TrieRouter } from "https://esm.sh/hono@4/router/trie-router";
import { zValidator } from "https://esm.sh/@hono/zod-validator@0.7.0?deps=hono@4,zod@4";
import { z } from "https://esm.sh/zod@4";

const CreateItemSchema = z.object({
  title: z.string().min(2).max(80),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
  tags: z.array(z.string()).default([]),
});

type Item = z.infer<typeof CreateItemSchema> & { id: number; createdAt: string };

const items: Item[] = [
  {
    id: 1,
    title: "Try Hono on Andromeda",
    priority: "high",
    tags: ["hono", "zod"],
    createdAt: new Date().toISOString(),
  },
];
let nextId = 2;

// TrieRouter avoids RegExpRouter's `[^]` wildcard regex which Nova's regex engine rejects.
const app = new Hono({ router: new TrieRouter() });

app.use("*", async (c, next) => {
  const start = performance.now();
  await next();
  const elapsed = (performance.now() - start).toFixed(2);
  c.header("X-Response-Time", `${elapsed}ms`);
});

app.get("/", (c) =>
  c.json({
    name: "hono-zod-example",
    runtime: `Andromeda ${version}`,
    endpoints: ["GET /items", "GET /items/:id", "POST /items", "DELETE /items/:id"],
  }));

app.get("/items", (c) => c.json({ items }));

app.get("/items/:id", (c) => {
  const id = Number(c.req.param("id"));
  const item = items.find((entry) => entry.id === id);
  if (!item) return c.json({ error: "Item not found" }, 404);
  return c.json({ item });
});

app.post(
  "/items",
  zValidator("json", CreateItemSchema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: "Validation failed",
          issues: result.error.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
        400,
      );
    }
  }),
  (c) => {
    const data = c.req.valid("json");
    const item: Item = {
      id: nextId++,
      ...data,
      createdAt: new Date().toISOString(),
    };
    items.push(item);
    return c.json({ item }, 201);
  },
);

app.delete("/items/:id", (c) => {
  const id = Number(c.req.param("id"));
  const index = items.findIndex((entry) => entry.id === id);
  if (index === -1) return c.json({ error: "Item not found" }, 404);
  const [removed] = items.splice(index, 1);
  return c.json({ deleted: removed });
});

const port = Number(env.get("PORT") ?? "8085");

serve({
  port,
  hostname: "127.0.0.1",
  onListen: ({ hostname, port }) => {
    console.log(`Hono + Zod server running at http://${hostname}:${port}/`);
  },
  handler: (req) => app.fetch(req),
});
