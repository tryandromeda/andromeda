// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const VERSION = "lists-v1";
const STATIC_CACHE = `${VERSION}-static`;
const IMAGE_CACHE = `${VERSION}-images`;
const OFFLINE_URL = "/public/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll([OFFLINE_URL, "/public/style.css", "/public/icons/icon-192.png"]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => !name.startsWith(VERSION)).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
    return;
  }
  // Images are content-addressed and never change, so the cache always wins
  if (url.pathname.startsWith("/images/")) {
    event.respondWith(cacheFirst(request, IMAGE_CACHE));
    return;
  }
  // Network first, so a deploy's new island scripts never meet the old page markup
  if (url.pathname.startsWith("/public/")) {
    event.respondWith(networkFirst(request, STATIC_CACHE));
  }
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw error;
  }
}

self.addEventListener("push", (event) => {
  let message;
  try {
    message = event.data.json();
  } catch {
    message = { title: "Lists", body: "You have a new notification", url: "/notifications", tag: "lists" };
  }
  event.waitUntil(Promise.all([
    self.registration.showNotification(message.title, {
      body: message.body || undefined,
      icon: "/public/icons/icon-192.png",
      badge: "/public/icons/badge-96.png",
      tag: message.tag,
      data: { url: message.url || "/notifications" },
      timestamp: Date.now(),
    }),
    updateUnread(message.unread),
  ]));
});

/** Shows the unread count on the installed app's icon and tells open tabs about it. */
async function updateUnread(unread) {
  if (typeof unread !== "number") return;
  if ("setAppBadge" in self.navigator) {
    try {
      if (unread > 0) await self.navigator.setAppBadge(unread);
      else await self.navigator.clearAppBadge();
    } catch {
      // Badging is best effort and unsupported in most desktop browsers
    }
  }
  const windows = await self.clients.matchAll({ type: "window" });
  for (const client of windows) client.postMessage({ type: "unread", unread });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/notifications", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    // Reuse an open tab instead of opening another one
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      await client.focus();
      if (client.url !== target && "navigate" in client) await client.navigate(target);
      return;
    }
    await self.clients.openWindow(target);
  })());
});

// Browsers rotate subscriptions now and then, so hand the new one to the server
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const keyResponse = await fetch("/api/push/key");
    const { publicKey } = await keyResponse.json();
    const subscription = await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: publicKey,
    });
    await fetch("/api/push/subscription", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    });
  })());
});
