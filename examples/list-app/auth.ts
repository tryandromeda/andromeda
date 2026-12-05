// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const ITERATIONS = 210_000;
const HASH = "SHA-512";
const SALT_BYTES = 16;
const KEY_BITS = 256;

/** Identifies the current scheme in a stored hash. See encode(). */
const SCHEME = "pbkdf2-sha512";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(Math.floor(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Constant-time comparison. Lengths aren't secret, so they're compared first. */
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function pbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number,
  hash: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash },
    key,
    KEY_BITS,
  );
  return toBase64(new Uint8Array(bits));
}

/** Encodes `pbkdf2-sha512$<iterations>$<salt>$<digest>`, so ITERATIONS can be raised later. */
function encode(salt: Uint8Array, digest: string): string {
  return `${SCHEME}$${ITERATIONS}$${toBase64(salt)}$${digest}`;
}

export interface PasswordHash {
  /** Legacy `users.salt` column. Empty for current hashes, which carry their own salt. */
  salt: string;
  hash: string;
}

export async function hashPassword(password: string): Promise<PasswordHash> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  return { salt: "", hash: encode(salt, await pbkdf2(password, salt, ITERATIONS, HASH)) };
}

/** Verifies `password` against the current scheme or a legacy salted-SHA-256 row. */
export async function verifyPassword(
  password: string,
  salt: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length === 4 && parts[0] === SCHEME) {
    const iterations = Number(parts[1]);
    if (!Number.isFinite(iterations) || iterations < 1) return false;
    const computed = await pbkdf2(
      password,
      fromBase64(parts[2]),
      iterations,
      HASH,
    );
    return timingSafeEqual(computed, parts[3]);
  }

  // Legacy: one round of SHA-256 over salt || password, hex-encoded.
  // Old runtime digest hashed a Uint8Array's string form ("192,81,..."), so both digests are accepted until rehash.
  const saltBytes = fromHex(salt);
  const passwordBytes = new TextEncoder().encode(password);
  const input = new Uint8Array(saltBytes.length + passwordBytes.length);
  input.set(saltBytes, 0);
  input.set(passwordBytes, saltBytes.length);

  const byteDigest = await crypto.subtle.digest("SHA-256", input);
  if (timingSafeEqual(toHex(new Uint8Array(byteDigest)), storedHash)) return true;

  const asDecimalText = new TextEncoder().encode(Array.from(input).join(","));
  const textDigest = await crypto.subtle.digest("SHA-256", asDecimalText);
  return timingSafeEqual(toHex(new Uint8Array(textDigest)), storedHash);
}

/** True if `storedHash` uses an older scheme or fewer iterations and should be re-hashed. */
export function needsRehash(storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== SCHEME) return true;
  const iterations = Number(parts[1]);
  return !Number.isFinite(iterations) || iterations < ITERATIONS;
}
