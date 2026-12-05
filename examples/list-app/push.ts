// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Desktop notifications through Web Push. A browser that turns them on hands us a
// subscription (an endpoint at its vendor's push service plus two keys), and every new
// notification row is encrypted for it (RFC 8291) and posted to that endpoint with a
// VAPID token (RFC 8292) proving it came from this server.
//
// This module runs its own SQL instead of importing db.ts, because db.ts imports it.

import type { DatabaseSync } from "./db.ts";

const encoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function base64UrlDecode(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((text.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// --- VAPID ----------------------------------------------------------------------

interface VapidKeys {
  privateKey: CryptoKey;
  /** The uncompressed public point, which browsers take as `applicationServerKey`. */
  publicKey: Uint8Array;
}

let vapidKeysPromise: Promise<VapidKeys> | null = null;

/**
 * The server's VAPID key pair, made on first use and kept in app_settings. It must stay
 * the same for as long as any subscription exists, since browsers bind each one to it.
 */
export function vapidKeys(db: DatabaseSync): Promise<VapidKeys> {
  vapidKeysPromise ??= loadVapidKeys(db);
  return vapidKeysPromise;
}

async function loadVapidKeys(db: DatabaseSync): Promise<VapidKeys> {
  const read = () =>
    (db.prepare("SELECT value FROM app_settings WHERE key = 'vapid_jwk'").get() as
      | { value: string }
      | undefined)?.value;
  let stored = read();
  if (!stored) {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ]) as CryptoKeyPair;
    const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    // OR IGNORE plus a re-read, so two workers racing on first use agree on one key
    db.prepare("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('vapid_jwk', ?)")
      .run(JSON.stringify(jwk));
    stored = read()!;
  }
  const jwk = JSON.parse(stored) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const publicKey = concat(new Uint8Array([4]), base64UrlDecode(jwk.x!), base64UrlDecode(jwk.y!));
  return { privateKey, publicKey };
}

/** A VAPID `Authorization` header value for a push service at `audience`. */
async function vapidAuthorization(keys: VapidKeys, audience: string, subject: string): Promise<string> {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = base64UrlEncode(encoder.encode(JSON.stringify({
    aud: audience,
    // Push services cap this at 24 hours
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  })));
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    keys.privateKey,
    encoder.encode(`${header}.${claims}`),
  );
  const token = `${header}.${claims}.${base64UrlEncode(new Uint8Array(signature))}`;
  return `vapid t=${token}, k=${base64UrlEncode(keys.publicKey)}`;
}

// --- Payload encryption (RFC 8291, aes128gcm) -------------------------------------

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8),
  );
}

/** The body a push service forwards to the browser. `testing` fixes the random parts for the RFC 8291 example. */
export async function encryptPushPayload(
  plaintext: Uint8Array,
  subscriptionKeys: { p256dh: string; auth: string },
  testing?: { serverKeys: CryptoKeyPair; salt: Uint8Array },
): Promise<Uint8Array> {
  const uaPublicBytes = base64UrlDecode(subscriptionKeys.p256dh);
  const authSecret = base64UrlDecode(subscriptionKeys.auth);
  const serverKeys = testing?.serverKeys ??
    await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const salt = testing?.salt ?? crypto.getRandomValues(new Uint8Array(16));

  const uaPublic = await crypto.subtle.importKey(
    "raw",
    uaPublicBytes,
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", serverKeys.publicKey) as ArrayBuffer);
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: uaPublic }, serverKeys.privateKey, 256),
  );

  const ikm = await hkdf(
    authSecret,
    sharedSecret,
    concat(encoder.encode("WebPush: info\0"), uaPublicBytes, asPublic),
    32,
  );
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  // A single record, so the padding delimiter is 0x02 and there's no extra padding
  const record = concat(plaintext, new Uint8Array([2]));
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, record));

  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

// --- Subscriptions --------------------------------------------------------------

export interface PushSubscriptionRow {
  id: number;
  user_id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  origin: string;
}

// The server posts to whatever endpoint a browser hands it, so only the browser
// vendors' push services are accepted. Anything else would let a signed-in user
// make this server send requests to hosts of their choosing.
const PUSH_SERVICE_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com"];
const PUSH_SERVICE_SUFFIXES = [".push.apple.com", ".notify.windows.com"];

export function isPushServiceEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_SERVICE_HOSTS.includes(host) || PUSH_SERVICE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/** Saves a browser's subscription. The same browser signing in as someone else moves it to them. */
export function savePushSubscription(
  db: DatabaseSync,
  userId: number,
  subscription: { endpoint: string; p256dh: string; auth: string },
  origin: string,
): void {
  db.prepare(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, origin, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
       origin = excluded.origin`,
  ).run(userId, subscription.endpoint, subscription.p256dh, subscription.auth, origin, new Date().toISOString());
}

export function deletePushSubscription(db: DatabaseSync, userId: number, endpoint: string): boolean {
  const result = db.prepare("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?")
    .run(userId, endpoint);
  return Number(result.changes) > 0;
}

export function pushSubscriptionsFor(db: DatabaseSync, userId: number): PushSubscriptionRow[] {
  return db.prepare("SELECT * FROM push_subscriptions WHERE user_id = ? ORDER BY id")
    .all(userId) as PushSubscriptionRow[];
}

// --- Sending ----------------------------------------------------------------------

export interface PushMessage {
  title: string;
  body: string;
  /** Where clicking the notification goes, as a path on this site. */
  url: string;
  /** Notifications with the same tag replace each other instead of piling up. */
  tag: string;
  unread: number;
}

export type PushResult = "sent" | "gone" | "failed";

/** Encrypts and posts one message to one subscription. */
export async function sendPush(
  db: DatabaseSync,
  subscription: PushSubscriptionRow,
  message: PushMessage,
): Promise<PushResult> {
  const keys = await vapidKeys(db);
  const body = await encryptPushPayload(encoder.encode(JSON.stringify(message)), subscription);
  const audience = new URL(subscription.endpoint).origin;
  // Apple rejects a subject that isn't an https URL or a mailto address
  const subject = Andromeda.env.get("VAPID_SUBJECT") ??
    (subscription.origin.startsWith("https://") ? subscription.origin : "mailto:lists@example.com");
  const response = await fetch(subscription.endpoint, {
    method: "POST",
    headers: {
      authorization: await vapidAuthorization(keys, audience, subject),
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: String(24 * 3600),
      urgency: "normal",
    },
    body,
    // fetch on this runtime can wait forever on a response without Content-Length
    signal: AbortSignal.timeout(10_000),
  });
  const detail = await response.text().catch(() => "");
  if (response.ok) return "sent";
  // The browser unsubscribed or the subscription expired, so it will never work again
  if (response.status === 404 || response.status === 410) {
    db.prepare("DELETE FROM push_subscriptions WHERE id = ?").run(subscription.id);
    return "gone";
  }
  console.error(`push to ${audience} failed with ${response.status} ${excerpt(detail, 200)}`);
  return "failed";
}

/** Sends `message` to every browser `userId` turned notifications on in. */
export async function pushToUser(db: DatabaseSync, userId: number, message: PushMessage): Promise<PushResult[]> {
  const results: PushResult[] = [];
  for (const subscription of pushSubscriptionsFor(db, userId)) {
    try {
      results.push(await sendPush(db, subscription, message));
    } catch (error) {
      console.error("push failed:", (error as Error).message);
      results.push("failed");
    }
  }
  return results;
}

const PHRASES: Record<string, string> = {
  follow: "followed you",
  list_like: "liked your list",
  comment: "commented on",
  reply: "replied to you on",
  comment_like: "liked your comment on",
  fork: "forked",
  pull_request: "opened a pull request on",
  mention: "mentioned you on",
  owner_added: "added you as an owner of",
};

const COMMENT_KINDS = ["comment", "reply", "comment_like", "mention"];

/** Cut by code point, since slicing a string past an emoji panics this engine. */
function excerpt(text: string, max: number): string {
  const chars = Array.from(text.replaceAll("\n", " ").trim());
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

/** The push message for one notification row, or null when there's nothing to say. */
export function notificationMessage(db: DatabaseSync, notificationId: number): { userId: number; message: PushMessage } | null {
  const row = db.prepare(
    `SELECT notifications.id, notifications.user_id, notifications.kind, notifications.list_id,
       actors.username AS actor,
       lists.title AS list_title,
       CASE WHEN lists.id IS NULL THEN 0
            WHEN lists.visibility = 'public' OR notifications.user_id IN (
              SELECT lists.owner_id UNION ALL
              SELECT list_owners.user_id FROM list_owners WHERE list_owners.list_id = lists.id
            ) THEN 1
            ELSE 0 END AS list_visible,
       comments.body AS comment_body,
       (SELECT COUNT(*) FROM notifications AS unread
         WHERE unread.user_id = notifications.user_id AND unread.read_at IS NULL) AS unread
     FROM notifications
     JOIN users AS actors ON actors.id = notifications.actor_id
     LEFT JOIN lists ON lists.id = notifications.list_id
     LEFT JOIN comments ON comments.id = notifications.comment_id
     WHERE notifications.id = ?`,
  ).get(notificationId) as
    | {
      id: number;
      user_id: number;
      kind: string;
      list_id: number | null;
      actor: string;
      list_title: string | null;
      list_visible: number;
      comment_body: string | null;
      unread: number;
    }
    | undefined;
  if (!row) return null;

  const showList = row.list_id !== null && row.list_visible === 1 && row.list_title !== null;
  if (row.list_id !== null && !showList) return null;
  const phrase = PHRASES[row.kind] ?? "did something on";
  return {
    userId: row.user_id,
    message: {
      title: showList ? `${row.actor} ${phrase} ${excerpt(row.list_title!, 60)}` : `${row.actor} ${phrase}`,
      // Notifications show plain text, so drop the markdown emphasis and code marks
      body: row.comment_body ?
        excerpt(row.comment_body.replaceAll("**", "").replaceAll("__", "").replaceAll("`", ""), 140) :
        "",
      url: showList ?
        `/lists/${row.list_id}${COMMENT_KINDS.includes(row.kind) ? "#comments" : ""}` :
        row.kind === "follow" ?
        `/u/${encodeURIComponent(row.actor)}` :
        "/notifications",
      tag: `notification-${row.id}`,
      unread: row.unread,
    },
  };
}

/**
 * Pushes a new notification row to its recipient's browsers in the background.
 * notify() calls this right after the insert and never waits for the network.
 */
export function queuePush(db: DatabaseSync, notificationId: number): void {
  const hasSubscriptions = db.prepare(
    `SELECT 1 FROM push_subscriptions
     WHERE user_id = (SELECT user_id FROM notifications WHERE id = ?) LIMIT 1`,
  ).get(notificationId);
  if (!hasSubscriptions) return;
  const send = async () => {
    try {
      const built = notificationMessage(db, notificationId);
      if (built) await pushToUser(db, built.userId, built.message);
    } catch (error) {
      console.error("push failed:", (error as Error).message);
    }
  };
  send();
}
