// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Lists app wiring. Behavior lives in routes/ and islands/.
// Islands are built automatically before the server starts.

import { App, buildIslands, bodyLimit, csrf, fileRoutes, defineIslands, hydrationRuntime, loadAssetManifest, logger, rateLimit, serveStatic, session } from "persei";
import type { ListState } from "./context.ts";
import {
  countUnreadNotifications,
  deleteUnusedImages,
  findUserById,
  openDb,
  SqliteRateLimitStore,
  SqliteSessionStore,
} from "./db.ts";
import { vapidKeys } from "./push.ts";

await Promise.resolve();

// Resolved from this file's location, not the cwd.
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname);

const PRODUCTION = Andromeda.env.get("APP_ENV") === "production";
const SESSION_SECRET = Andromeda.env.get("SESSION_SECRET") ?? (PRODUCTION ? "" : "dev-secret-change-me");
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required in production");
const ASSET_MANIFEST = Andromeda.env.get("ASSET_MANIFEST");

const PUBLIC_ORIGIN = Andromeda.env.get("PUBLIC_ORIGIN");
if (PRODUCTION && !PUBLIC_ORIGIN) throw new Error("PUBLIC_ORIGIN is required in production");
const PORT = Number(Andromeda.env.get("PORT") ?? "8090");
// Not HOSTNAME: Docker sets that to the container ID.
const BIND_HOST = Andromeda.env.get("BIND_HOST") ?? "0.0.0.0";
// Overridable so deployments can use a mounted volume.
const DB_PATH = Andromeda.env.get("DB_PATH") ?? `${HERE}list-app.sqlite`;

// serve() workers re-run this file with `globalThis.name` set to `serve-worker-N`.
const isServeWorker = typeof globalThis.name === "string" &&
  globalThis.name.startsWith("serve-worker-");
const JOBS = Math.max(1, Number(Andromeda.env.get("ANDROMEDA_JOBS") ?? "1") || 1);

const manifest = ASSET_MANIFEST
  ? loadAssetManifest(ASSET_MANIFEST)
  : await buildIslands(`${HERE}islands`, { outDir: `${HERE}public/assets` });

const db = openDb(DB_PATH);

// Make the push key before any worker starts, so they all read the same one
if (!isServeWorker) await vapidKeys(db);

// Hourly sweep for unused tier-list images, primary process only.
if (!isServeWorker) {
  const sweepImages = () => {
    try {
      const removed = deleteUnusedImages(db);
      if (removed > 0) {
        console.log(`Removed ${removed} unused image${removed === 1 ? "" : "s"}`);
      }
    } catch (error) {
      console.error("Image cleanup failed:", (error as Error).message);
    }
  };
  sweepImages();
  setInterval(sweepImages, 60 * 60_000);
}
const islands = await defineIslands(`${HERE}islands`, { manifest });
if (!isServeWorker) {
  console.log("Discovered islands:", Object.keys(islands).join(", "));
}

const app = new App<ListState>();

app.use(logger());
app.use(bodyLimit(10 * 1024 * 1024));
app.use(csrf({ allowedOrigins: PUBLIC_ORIGIN ? [PUBLIC_ORIGIN] : [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`] }));

// Rate limit before session and route work. Budgets are per client IP; static assets are unlimited.
app.use(rateLimit({
  store: new SqliteRateLimitStore(db),
  rules: [
    {
      // Tight budget against online password guessing.
      name: "auth",
      limit: 10,
      windowMs: 15 * 60_000,
      match: (ctx) =>
        ctx.method === "POST" &&
        (ctx.path === "/login" || ctx.path === "/signup"),
    },
    {
      // Moving or editing an item. Ranking a tier list sends one per drag.
      name: "arrange",
      limit: 300,
      windowMs: 60_000,
      match: (ctx) =>
        ctx.method === "PUT" && /^\/api\/lists\/\d+\/items\/\d+$/.test(ctx.path),
    },
    {
      // Adding items. Dropping a folder of pictures sends one request each.
      name: "add-items",
      limit: 200,
      windowMs: 60_000,
      match: (ctx) =>
        ctx.method === "POST" && /^\/api\/lists\/\d+\/items$/.test(ctx.path),
    },
    {
      // Every other write.
      name: "write",
      limit: 60,
      windowMs: 60_000,
      match: (ctx) => ctx.method !== "GET" && ctx.method !== "HEAD",
    },
    {
      name: "read",
      limit: 300,
      windowMs: 60_000,
      // Images are exempt like static assets.
      match: (ctx) =>
        !ctx.path.startsWith("/public/") && !ctx.path.startsWith("/assets/") && !ctx.path.startsWith("/images/"),
    },
  ],
}));
// Sessions in SQLite so every serve() worker sees them.
app.use(session({
  secret: SESSION_SECRET,
  store: new SqliteSessionStore(db),
  cookie: { secure: PRODUCTION },
}));
app.use(hydrationRuntime({ manifest }));
app.use(serveStatic({ root: `${HERE}public/assets`, prefix: "/assets", maxAgeSeconds: 31536000 }));
app.use(serveStatic({ root: `${HERE}public`, prefix: "/public" }));

// Per-request state that routes read via helpers.ts.
app.use((ctx, next) => {
  ctx.state.db = db;
  ctx.state.islands = islands;
  const userSession = ctx.state.session;
  const userId = userSession.get("userId") as number | undefined;
  const currentUser = userId ? (findUserById(db, userId) ?? null) : null;
  ctx.state.user = currentUser;
  ctx.state.unreadCount = currentUser ?
    countUnreadNotifications(db, currentUser.id) :
    0;
  return next();
});

// Served from the root, not /public, so the service worker's scope is the whole site
app.get("/sw.js", (ctx) =>
  ctx.text(Andromeda.readTextFileSync(`${HERE}public/sw.js`), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      // Browsers check for a new worker on every visit, so never let a stale one stick
      "cache-control": "no-cache",
    },
  }));

await fileRoutes(app, { routesDir: `${HERE}routes` });

app.listen({
  port: PORT,
  hostname: BIND_HOST,
  // Required for serve() to spawn workers (count from ANDROMEDA_JOBS). Each worker re-runs this
  // file, so cross-request state lives in SQLite. Keep ANDROMEDA_JOBS at or below the vCPU count.
  entry: import.meta.url,
  onListen: ({ hostname, port }) => {
    // Only the primary logs the banner.
    if (!isServeWorker) {
      console.log(
        `✅ Lists running at http://${hostname}:${port}/ (${JOBS} ${
          JOBS === 1 ? "worker" : "workers"
        })`,
      );
    }
  },
});
