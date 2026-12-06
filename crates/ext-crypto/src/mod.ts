// deno-lint-ignore-file no-unused-vars no-explicit-any
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

const webidl = (globalThis as any).webidl;

// Enum converters for Crypto API
const KeyFormat = webidl.createEnumConverter("KeyFormat", [
  "raw",
  "pkcs8",
  "spki",
  "jwk",
]);

const KeyType = webidl.createEnumConverter("KeyType", [
  "public",
  "private",
  "secret",
]);

const KeyUsage = webidl.createEnumConverter("KeyUsage", [
  "encrypt",
  "decrypt",
  "sign",
  "verify",
  "deriveKey",
  "deriveBits",
  "wrapKey",
  "unwrapKey",
]);

const AlgorithmIdentifierConverter = webidl.createUnionConverter([
  {
    test: (V: any) => typeof V === "object" && V !== null,
    convert: (V: any) => V,
  },
  { test: (V: any) => typeof V === "string", convert: (V: any) => V as string },
]);

// AesGcmParams dictionary
const AesGcmParams = webidl.createDictionaryConverter("AesGcmParams", [], [
  {
    key: "name",
    converter: webidl.converters.DOMString,
    required: true,
  },
  {
    key: "iv",
    converter: webidl.converters.BufferSource,
    required: true,
  },
  {
    key: "additionalData",
    converter: webidl.converters.BufferSource,
  },
  {
    key: "tagLength",
    converter: webidl.converters.octet,
  },
]);

// AesKeyGenParams dictionary
const AesKeyGenParams = webidl.createDictionaryConverter(
  "AesKeyGenParams",
  [],
  [
    {
      key: "name",
      converter: webidl.converters.DOMString,
      required: true,
    },
    {
      key: "length",
      converter: webidl.converters["unsigned short"],
      required: true,
    },
  ],
);

// RsaHashedKeyGenParams dictionary
const RsaHashedKeyGenParams = webidl.createDictionaryConverter(
  "RsaHashedKeyGenParams",
  [],
  [
    {
      key: "name",
      converter: webidl.converters.DOMString,
      required: true,
    },
    {
      key: "modulusLength",
      converter: webidl.converters["unsigned long"],
      required: true,
    },
    {
      key: "publicExponent",
      converter: webidl.converters.BufferSource,
      required: true,
    },
    {
      key: "hash",
      converter: webidl.converters.AlgorithmIdentifier,
      required: true,
    },
  ],
);

// HmacKeyGenParams dictionary
const HmacKeyGenParams = webidl.createDictionaryConverter(
  "HmacKeyGenParams",
  [],
  [
    {
      key: "name",
      converter: webidl.converters.DOMString,
      required: true,
    },
    {
      key: "hash",
      converter: webidl.converters.AlgorithmIdentifier,
      required: true,
    },
    {
      key: "length",
      converter: webidl.converters["unsigned long"],
    },
  ],
);

// EcKeyGenParams dictionary
const EcKeyGenParams = webidl.createDictionaryConverter(
  "EcKeyGenParams",
  [],
  [
    {
      key: "name",
      converter: webidl.converters.DOMString,
      required: true,
    },
    {
      key: "namedCurve",
      converter: webidl.converters.DOMString,
      required: true,
    },
  ],
);
// Internal slots for CryptoKey (using Symbols for privacy)
const _type = Symbol("[[type]]");
const _extractable = Symbol("[[extractable]]");
const _algorithm = Symbol("[[algorithm]]");
const _usages = Symbol("[[usages]]");
const _handle = Symbol("[[handle]]");

/**
 * CryptoKey interface representing a cryptographic key.
 * Following the Web Crypto API specification with internal slots.
 */
class CryptoKey {
  [_type]: any;
  [_extractable]: any;
  [_algorithm]: any;
  [_usages]: any;
  [_handle]: any;

  constructor() {
    webidl.illegalConstructor();
  }

  /** The type of the key (public, private, or secret) */
  get type(): string {
    webidl.assertBranded(this, CryptoKeyPrototype);
    return this[_type];
  }

  /** Whether the key can be extracted */
  get extractable(): boolean {
    webidl.assertBranded(this, CryptoKeyPrototype);
    return this[_extractable];
  }

  /** The algorithm used with this key */
  get algorithm(): object {
    webidl.assertBranded(this, CryptoKeyPrototype);
    return this[_algorithm];
  }

  /** The allowed usages for this key */
  get usages(): string[] {
    webidl.assertBranded(this, CryptoKeyPrototype);
    return this[_usages];
  }
}

const CryptoKeyPrototype = CryptoKey.prototype;
webidl.configureInterface(CryptoKey);

// CryptoKey converter for WebIDL
const CryptoKeyConverter = webidl.createInterfaceConverter(
  "CryptoKey",
  CryptoKeyPrototype,
);

/** Bytes of a BufferSource, without copying when it already views its whole buffer. */
function toBytes(source: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (source instanceof Uint8Array) return source;
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  const view = source as ArrayBufferView;
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Build a CryptoKey whose material stays on the JS side.
 *
 * Uses `webidl.createBranded` because the CryptoKey constructor is illegal per spec.
 */
function createRawCryptoKey(
  algorithm: { name: string },
  material: Uint8Array,
  extractable: boolean,
  usages: KeyUsage[],
): CryptoKey {
  const key = webidl.createBranded(CryptoKey) as CryptoKey;
  key[_type] = "secret";
  key[_extractable] = extractable;
  key[_algorithm] = algorithm;
  key[_usages] = usages;
  key[_handle] = material;
  return key;
}

/** Algorithms whose keys are raw secrets handled in JS (see createRawCryptoKey). */
const RAW_SECRET_ALGORITHMS = ["PBKDF2", "HKDF"];

// These keys hold plain bytes in [[handle]] and use stateless native calls
// (internal_subtle_raw). OKP keys hold the 32-byte seed/scalar or public key, P-256
// keys hold the 32-byte private scalar or the 65-byte uncompressed public point.

const RAW_KEY_ALGORITHMS = ["HMAC", "AES-CTR", "AES-GCM", "Ed25519", "X25519", "ECDSA", "ECDH"];
const EC_ALGORITHMS = ["ECDSA", "ECDH"];
const AES_ALGORITHMS = ["AES-CTR", "AES-GCM"];

// The native op copies the whole underlying buffer, so pass an exact view
function exactView(bytes: Uint8Array): Uint8Array {
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
}

// Native errors that start with a DOMException name are rethrown as that DOMException
function nativeCall<T>(call: () => T): T {
  try {
    return call();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    for (const name of ["NotSupportedError", "OperationError", "DataError"]) {
      if (message.startsWith(`${name}: `)) {
        throw new DOMException(message.slice(name.length + 2), name);
      }
    }
    throw error;
  }
}

function rawOp(op: string, ...args: (Uint8Array | string | number)[]): string {
  return nativeCall(() =>
    __andromeda__.internal_subtle_raw(
      op,
      ...args.map((arg) => arg instanceof Uint8Array ? exactView(arg) : String(arg)),
    ) as string
  );
}

function rawOpBytes(op: string, ...args: (Uint8Array | string | number)[]): ArrayBuffer {
  const bytes = nativeCall(() =>
    __andromeda__.internal_subtle_raw_bytes(
      op,
      ...args.map((arg) => arg instanceof Uint8Array ? exactView(arg) : String(arg)),
    ) as Uint8Array
  );
  return bytes.buffer as ArrayBuffer;
}

function createKey(
  type: "secret" | "public" | "private",
  algorithm: object,
  material: Uint8Array,
  extractable: boolean,
  usages: KeyUsage[],
): CryptoKey {
  const key = webidl.createBranded(CryptoKey) as CryptoKey;
  key[_type] = type;
  key[_extractable] = extractable;
  key[_algorithm] = algorithm;
  key[_usages] = usages;
  // Copy so later changes to the caller's buffer can't change the key
  key[_handle] = new Uint8Array(material);
  return key;
}

function isRawKey(key: CryptoKey): boolean {
  return RAW_KEY_ALGORITHMS.includes((key[_algorithm] as { name: string }).name) &&
    key[_handle] instanceof Uint8Array;
}

function keyBytes(key: CryptoKey): Uint8Array {
  return key[_handle] as Uint8Array;
}

/** Normalize a hash name ("sha-256", { name: "SHA-256" }) to "SHA-256". */
function hashName(hash: unknown, context: string): string {
  const name = typeof hash === "string" ?
    hash :
    (hash as { name?: unknown } | undefined)?.name;
  if (typeof name !== "string") throw new TypeError(`${context}: hash: Missing`);
  const upper = name.toUpperCase();
  if (!["SHA-1", "SHA-256", "SHA-384", "SHA-512"].includes(upper)) {
    throw new DOMException(`${context}: unsupported hash ${name}`, "NotSupportedError");
  }
  return upper;
}

function requireUsage(key: CryptoKey, usage: KeyUsage, algorithm: string): void {
  const keyAlgorithm = (key[_algorithm] as { name: string }).name;
  if (keyAlgorithm !== algorithm || !(key[_handle] instanceof Uint8Array)) {
    throw new DOMException(
      `The key is for ${keyAlgorithm}, not ${algorithm}`,
      "InvalidAccessError",
    );
  }
  if (!(key[_usages] as KeyUsage[]).includes(usage)) {
    throw new DOMException(`The key does not allow ${usage}`, "InvalidAccessError");
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(text: unknown, field: string): Uint8Array {
  if (typeof text !== "string") {
    throw new DOMException(`JWK member "${field}" is missing`, "DataError");
  }
  const padded = text.replaceAll("-", "+").replaceAll("_", "/") +
    "===".slice((text.length + 3) % 4);
  try {
    return base64ToBytes(padded);
  } catch {
    throw new DOMException(`JWK member "${field}" is not base64url`, "DataError");
  }
}

// Fixed DER prefixes for 32-byte Ed25519/X25519 keys (RFC 8410)
const OKP_OID: Record<string, number> = { Ed25519: 0x70, X25519: 0x6e };

function pkcs8Prefix(name: string): number[] {
  return [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, OKP_OID[name], 0x04, 0x22, 0x04, 0x20];
}

function spkiPrefix(name: string): number[] {
  return [0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, OKP_OID[name], 0x03, 0x21, 0x00];
}

function withPrefix(prefix: number[], key: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(prefix.length + key.length);
  out.set(prefix);
  out.set(key, prefix.length);
  return out.buffer as ArrayBuffer;
}

function stripPrefix(prefix: number[], data: Uint8Array, what: string): Uint8Array {
  if (data.length !== prefix.length + 32 || prefix.some((byte, i) => data[i] !== byte)) {
    throw new DOMException(`Invalid ${what}`, "DataError");
  }
  return data.slice(prefix.length);
}

const OKP_USAGES: Record<string, { private: KeyUsage[]; public: KeyUsage[] }> = {
  Ed25519: { private: ["sign"], public: ["verify"] },
  X25519: { private: ["deriveKey", "deriveBits"], public: [] },
};

function okpPublicFromPrivate(name: string, privateKey: Uint8Array): Uint8Array {
  return base64ToBytes(rawOp(name === "Ed25519" ? "ed25519-public" : "x25519-public", privateKey));
}

function hmacDefaultLength(hash: string): number {
  return hash === "SHA-384" || hash === "SHA-512" ? 1024 : 512;
}

function generateRawKey(
  algorithm: Record<string, unknown>,
  extractable: boolean,
  usages: KeyUsage[],
): CryptoKey | CryptoKeyPair {
  const name = algorithm.name as string;
  if (name === "HMAC") {
    validateKeyUsages(usages, ["sign", "verify"]);
    const hash = hashName(algorithm.hash, "HMAC");
    const length = algorithm.length === undefined ? hmacDefaultLength(hash) : Number(algorithm.length);
    if (!Number.isInteger(length) || length <= 0 || length % 8 !== 0) {
      throw new DOMException("HMAC key length must be a positive multiple of 8", "OperationError");
    }
    if (usages.length === 0) throw new DOMException("Usages cannot be empty", "SyntaxError");
    const material = crypto.getRandomValues(new Uint8Array(length / 8));
    return createKey("secret", { name, hash: { name: hash }, length }, material, extractable, usages);
  }
  if (AES_ALGORITHMS.includes(name)) {
    validateKeyUsages(usages, ["encrypt", "decrypt", "wrapKey", "unwrapKey"]);
    if (algorithm.length === undefined) throw new TypeError(`${name}: length: Missing`);
    const length = Number(algorithm.length);
    if (![128, 192, 256].includes(length)) {
      throw new DOMException("AES key length must be 128, 192 or 256", "OperationError");
    }
    if (usages.length === 0) throw new DOMException("Usages cannot be empty", "SyntaxError");
    const material = crypto.getRandomValues(new Uint8Array(length / 8));
    return createKey("secret", { name, length }, material, extractable, usages);
  }
  if (EC_ALGORITHMS.includes(name)) {
    const namedCurve = ecCurve(algorithm);
    const allowed = EC_USAGES[name];
    validateKeyUsages(usages, [...allowed.private, ...allowed.public]);
    const privateUsages = usageIntersection(usages, allowed.private);
    if (privateUsages.length === 0) throw new DOMException("Usages cannot be empty", "SyntaxError");
    const { privateKey, publicKey } = generateP256();
    const keyAlgorithm = { name, namedCurve };
    return {
      publicKey: createKey("public", keyAlgorithm, publicKey, true, usageIntersection(usages, allowed.public)),
      privateKey: createKey("private", keyAlgorithm, privateKey, extractable, privateUsages),
    } as CryptoKeyPair;
  }
  // Ed25519 / X25519
  const allowed = OKP_USAGES[name];
  validateKeyUsages(usages, [...allowed.private, ...allowed.public]);
  const privateUsages = usageIntersection(usages, allowed.private);
  if (privateUsages.length === 0) throw new DOMException("Usages cannot be empty", "SyntaxError");
  const privateKey = crypto.getRandomValues(new Uint8Array(32));
  const publicKey = okpPublicFromPrivate(name, privateKey);
  return {
    // Public keys are always extractable
    publicKey: createKey("public", { name }, publicKey, true, usageIntersection(usages, allowed.public)),
    privateKey: createKey("private", { name }, privateKey, extractable, privateUsages),
  } as CryptoKeyPair;
}

function importRawKey(
  format: string,
  keyData: unknown,
  algorithm: Record<string, unknown>,
  extractable: boolean,
  usages: KeyUsage[],
): CryptoKey {
  const name = algorithm.name as string;
  const jwk = format === "jwk" ? keyData as Record<string, unknown> : null;
  const data = format === "jwk" ? null : toBytes(keyData as ArrayBuffer | ArrayBufferView);

  if (name === "HMAC" || AES_ALGORITHMS.includes(name)) {
    if (format !== "raw" && format !== "jwk") {
      throw new DOMException(`${name} keys can only be imported as "raw" or "jwk"`, "NotSupportedError");
    }
    if (jwk && jwk.kty !== "oct") throw new DOMException('JWK "kty" must be "oct"', "DataError");
    const material = jwk ? base64UrlDecode(jwk.k, "k") : data!;
    if (name === "HMAC") {
      validateKeyUsages(usages, ["sign", "verify"]);
      const hash = hashName(algorithm.hash, "HMAC");
      if (material.length === 0) throw new DOMException("HMAC key cannot be empty", "DataError");
      const length = algorithm.length === undefined ? material.length * 8 : Number(algorithm.length);
      if (length > material.length * 8 || length <= (material.length - 1) * 8) {
        throw new DOMException("HMAC length doesn't match the key data", "DataError");
      }
      return createKey("secret", { name, hash: { name: hash }, length }, material, extractable, usages);
    }
    validateKeyUsages(usages, ["encrypt", "decrypt", "wrapKey", "unwrapKey"]);
    if (![16, 24, 32].includes(material.length)) {
      throw new DOMException("AES keys must be 128, 192 or 256 bits", "DataError");
    }
    return createKey("secret", { name, length: material.length * 8 }, material, extractable, usages);
  }

  if (EC_ALGORITHMS.includes(name)) {
    return importEcKey(format, data, jwk, name, ecCurve(algorithm), extractable, usages);
  }

  // Ed25519 / X25519
  const allowed = OKP_USAGES[name];
  let type: "public" | "private";
  let material: Uint8Array;
  if (format === "raw" || format === "spki") {
    type = "public";
    material = format === "raw" ? data! : stripPrefix(spkiPrefix(name), data!, `${name} SubjectPublicKeyInfo`);
    if (material.length !== 32) throw new DOMException(`${name} public keys are 32 bytes`, "DataError");
  } else if (format === "pkcs8") {
    type = "private";
    material = stripPrefix(pkcs8Prefix(name), data!, `${name} PKCS #8 key`);
  } else {
    if (jwk!.kty !== "OKP" || jwk!.crv !== name) {
      throw new DOMException(`JWK must have kty "OKP" and crv "${name}"`, "DataError");
    }
    type = jwk!.d === undefined ? "public" : "private";
    material = base64UrlDecode(type === "private" ? jwk!.d : jwk!.x, type === "private" ? "d" : "x");
    if (material.length !== 32) throw new DOMException(`${name} keys are 32 bytes`, "DataError");
    if (type === "private" && jwk!.x !== undefined) {
      const expected = bytesToBase64(okpPublicFromPrivate(name, material));
      if (bytesToBase64(base64UrlDecode(jwk!.x, "x")) !== expected) {
        throw new DOMException('JWK "x" doesn\'t match "d"', "DataError");
      }
    }
  }
  validateKeyUsages(usages, type === "private" ? allowed.private : allowed.public);
  if (type === "private" && usages.length === 0) {
    throw new DOMException("Usages cannot be empty", "SyntaxError");
  }
  return createKey(type, { name }, material, extractable, usages);
}

function exportRawKey(format: string, key: CryptoKey): ArrayBuffer | object {
  if (!key[_extractable]) {
    throw new DOMException("The key is not extractable", "InvalidAccessError");
  }
  const algorithm = key[_algorithm] as { name: string; hash?: { name: string } };
  const name = algorithm.name;
  const material = keyBytes(key);
  const type = key[_type] as string;
  const jwkCommon = { ext: key[_extractable], key_ops: [...(key[_usages] as KeyUsage[])] };

  if (EC_ALGORITHMS.includes(name)) return exportEcKey(format, key, jwkCommon);
  if (type === "secret") {
    if (format === "raw") return material.slice().buffer as ArrayBuffer;
    if (format === "jwk") {
      const alg = name === "HMAC" ?
        `HS${algorithm.hash!.name.slice(4)}` :
        `A${material.length * 8}${name.slice(4)}`;
      return { kty: "oct", k: base64UrlEncode(material), alg, ...jwkCommon };
    }
    throw new DOMException(`${name} keys can only be exported as "raw" or "jwk"`, "NotSupportedError");
  }
  if (type === "public") {
    if (format === "raw") return material.slice().buffer as ArrayBuffer;
    if (format === "spki") return withPrefix(spkiPrefix(name), material);
    if (format === "jwk") return { kty: "OKP", crv: name, x: base64UrlEncode(material), ...jwkCommon };
    throw new DOMException(`${name} public keys can't be exported as "${format}"`, "NotSupportedError");
  }
  if (format === "pkcs8") return withPrefix(pkcs8Prefix(name), material);
  if (format === "jwk") {
    return {
      kty: "OKP",
      crv: name,
      x: base64UrlEncode(okpPublicFromPrivate(name, material)),
      d: base64UrlEncode(material),
      ...jwkCommon,
    };
  }
  throw new DOMException(`${name} private keys can't be exported as "${format}"`, "NotSupportedError");
}

/** AES-CTR encrypt and decrypt are the same operation. */
function aesCtr(params: Record<string, unknown>, key: CryptoKey, data: Uint8Array, usage: KeyUsage): ArrayBuffer {
  requireUsage(key, usage, "AES-CTR");
  if (params.counter === undefined) throw new TypeError("AES-CTR: counter: Missing");
  const counter = toBytes(params.counter as ArrayBuffer | ArrayBufferView);
  const length = Number(params.length);
  if (counter.length !== 16) {
    throw new DOMException("AES-CTR counter must be 16 bytes", "OperationError");
  }
  if (!Number.isInteger(length) || length < 1 || length > 128) {
    throw new DOMException("AES-CTR length must be between 1 and 128", "OperationError");
  }
  return rawOpBytes("aes-ctr", keyBytes(key), counter, data, length);
}

/** X25519 key agreement. `length` is in bits, null for the whole 256-bit secret. */
function x25519DeriveBits(
  params: Record<string, unknown>,
  baseKey: CryptoKey,
  length: number | null,
): ArrayBuffer {
  requireUsage(baseKey, "deriveBits", "X25519");
  if (baseKey[_type] !== "private") {
    throw new DOMException("X25519 needs the private key as the base key", "InvalidAccessError");
  }
  const peer = params.public as CryptoKey | undefined;
  if (!peer || !(peer instanceof CryptoKey)) throw new TypeError("X25519: public: Missing");
  if ((peer[_algorithm] as { name: string }).name !== "X25519" || peer[_type] !== "public") {
    throw new DOMException("X25519: public must be an X25519 public key", "InvalidAccessError");
  }
  const secret = base64ToBytes(rawOp("x25519-derive", keyBytes(baseKey), keyBytes(peer)));
  // The spec requires refusing a small-order peer key (all-zero secret)
  if (secret.every((byte) => byte === 0)) {
    throw new DOMException("X25519 shared secret is all zeroes", "OperationError");
  }
  if (length === null) return secret.buffer as ArrayBuffer;
  if (length > 256) {
    throw new DOMException("X25519 can derive at most 256 bits", "OperationError");
  }
  const out = secret.slice(0, Math.ceil(length / 8));
  if (length % 8 !== 0) out[out.length - 1] &= 0xff << (8 - (length % 8));
  return out.buffer as ArrayBuffer;
}

const EC_USAGES: Record<string, { private: KeyUsage[]; public: KeyUsage[] }> = {
  ECDSA: { private: ["sign"], public: ["verify"] },
  ECDH: { private: ["deriveKey", "deriveBits"], public: [] },
};

function ecCurve(algorithm: Record<string, unknown>): string {
  const namedCurve = algorithm.namedCurve;
  if (typeof namedCurve !== "string") throw new TypeError(`${algorithm.name}: namedCurve: Missing`);
  if (namedCurve !== "P-256") {
    throw new DOMException(`${algorithm.name} supports only the P-256 curve`, "NotSupportedError");
  }
  return namedCurve;
}

function generateP256(): { privateKey: Uint8Array; publicKey: Uint8Array } {
  // A random 32-byte value is a valid scalar unless it is zero or at least the group order,
  // which is vanishingly rare, so retry on the native op rejecting it
  for (;;) {
    const privateKey = crypto.getRandomValues(new Uint8Array(32));
    try {
      return { privateKey, publicKey: base64ToBytes(rawOp("p256-public", privateKey)) };
    } catch {
      continue;
    }
  }
}

function importEcKey(
  format: string,
  data: Uint8Array | null,
  jwk: Record<string, unknown> | null,
  name: string,
  namedCurve: string,
  extractable: boolean,
  usages: KeyUsage[],
): CryptoKey {
  const allowed = EC_USAGES[name];
  let type: "public" | "private";
  let material: Uint8Array;
  const dataError = (call: () => string) => {
    try {
      return base64ToBytes(call());
    } catch (error) {
      if (error instanceof DOMException) throw error;
      throw new DOMException((error as Error).message, "DataError");
    }
  };
  if (format === "raw") {
    type = "public";
    material = dataError(() => rawOp("p256-normalize-public", data!));
  } else if (format === "spki") {
    type = "public";
    material = dataError(() => rawOp("p256-spki-decode", data!));
  } else if (format === "pkcs8") {
    type = "private";
    material = dataError(() => rawOp("p256-pkcs8-decode", data!));
  } else {
    if (jwk!.kty !== "EC" || jwk!.crv !== namedCurve) {
      throw new DOMException(`JWK must have kty "EC" and crv "${namedCurve}"`, "DataError");
    }
    const x = base64UrlDecode(jwk!.x, "x");
    const y = base64UrlDecode(jwk!.y, "y");
    if (x.length !== 32 || y.length !== 32) throw new DOMException("JWK x and y must be 32 bytes", "DataError");
    const point = new Uint8Array(65);
    point[0] = 4;
    point.set(x, 1);
    point.set(y, 33);
    const publicKey = dataError(() => rawOp("p256-normalize-public", point));
    if (jwk!.d === undefined) {
      type = "public";
      material = publicKey;
    } else {
      type = "private";
      material = base64UrlDecode(jwk!.d, "d");
      const derived = dataError(() => rawOp("p256-public", material));
      if (bytesToBase64(derived) !== bytesToBase64(publicKey)) {
        throw new DOMException('JWK "x" and "y" don\'t match "d"', "DataError");
      }
    }
  }
  validateKeyUsages(usages, type === "private" ? allowed.private : allowed.public);
  if (type === "private" && usages.length === 0) {
    throw new DOMException("Usages cannot be empty", "SyntaxError");
  }
  // Public keys are always extractable
  return createKey(type, { name, namedCurve }, material, type === "public" ? true : extractable, usages);
}

function exportEcKey(format: string, key: CryptoKey, jwkCommon: object): ArrayBuffer | object {
  const algorithm = key[_algorithm] as { name: string; namedCurve: string };
  const material = keyBytes(key);
  const isPrivate = key[_type] === "private";
  const point = isPrivate ? base64ToBytes(rawOp("p256-public", material)) : material;
  if (format === "jwk") {
    return {
      kty: "EC",
      crv: algorithm.namedCurve,
      x: base64UrlEncode(point.slice(1, 33)),
      y: base64UrlEncode(point.slice(33, 65)),
      ...(isPrivate ? { d: base64UrlEncode(material) } : {}),
      ...jwkCommon,
    };
  }
  if (isPrivate && format === "pkcs8") return rawOpBytes("p256-pkcs8-encode", material);
  if (!isPrivate && format === "raw") return material.slice().buffer as ArrayBuffer;
  if (!isPrivate && format === "spki") return rawOpBytes("p256-spki-encode", material);
  throw new DOMException(
    `${algorithm.name} ${key[_type]} keys can't be exported as "${format}"`,
    "NotSupportedError",
  );
}

function aesGcm(params: Record<string, unknown>, key: CryptoKey, data: Uint8Array, usage: KeyUsage): ArrayBuffer {
  requireUsage(key, usage, "AES-GCM");
  if (params.iv === undefined) throw new TypeError("AES-GCM: iv: Missing");
  const tagLength = params.tagLength === undefined ? 128 : Number(params.tagLength);
  if (![32, 64, 96, 104, 112, 120, 128].includes(tagLength)) {
    throw new DOMException("AES-GCM tagLength is not valid", "OperationError");
  }
  if (tagLength !== 128) {
    throw new DOMException("AES-GCM supports only a 128 bit tag", "NotSupportedError");
  }
  const iv = toBytes(params.iv as ArrayBuffer | ArrayBufferView);
  const aad = params.additionalData === undefined ?
    new Uint8Array(0) :
    toBytes(params.additionalData as ArrayBuffer | ArrayBufferView);
  if (usage === "decrypt" && data.length < 16) {
    throw new DOMException("The data is shorter than the AES-GCM tag", "OperationError");
  }
  return rawOpBytes(usage === "encrypt" ? "aes-gcm-encrypt" : "aes-gcm-decrypt", keyBytes(key), iv, data, aad);
}

function ecdsaSign(params: Record<string, unknown>, key: CryptoKey, data: Uint8Array): ArrayBuffer {
  requireUsage(key, "sign", "ECDSA");
  if (key[_type] !== "private") throw new DOMException("Signing needs a private key", "InvalidAccessError");
  return rawOpBytes("ecdsa-p256-sign", hashName(params.hash, "ECDSA"), keyBytes(key), data);
}

function ecdsaVerify(
  params: Record<string, unknown>,
  key: CryptoKey,
  signature: Uint8Array,
  data: Uint8Array,
): boolean {
  requireUsage(key, "verify", "ECDSA");
  if (key[_type] !== "public") throw new DOMException("Verifying needs a public key", "InvalidAccessError");
  return rawOp("ecdsa-p256-verify", hashName(params.hash, "ECDSA"), keyBytes(key), data, signature) === "1";
}

/** ECDH key agreement. `length` is in bits, null for the whole 256-bit secret. */
function ecdhDeriveBits(params: Record<string, unknown>, baseKey: CryptoKey, length: number | null): ArrayBuffer {
  requireUsage(baseKey, "deriveBits", "ECDH");
  if (baseKey[_type] !== "private") {
    throw new DOMException("ECDH needs the private key as the base key", "InvalidAccessError");
  }
  const peer = params.public as CryptoKey | undefined;
  if (!peer || !(peer instanceof CryptoKey)) throw new TypeError("ECDH: public: Missing");
  const peerAlgorithm = peer[_algorithm] as { name: string; namedCurve?: string };
  if (peerAlgorithm.name !== "ECDH" || peer[_type] !== "public") {
    throw new DOMException("ECDH: public must be an ECDH public key", "InvalidAccessError");
  }
  if (peerAlgorithm.namedCurve !== (baseKey[_algorithm] as { namedCurve: string }).namedCurve) {
    throw new DOMException("ECDH keys must use the same curve", "InvalidAccessError");
  }
  const secret = base64ToBytes(rawOp("ecdh-p256-derive", keyBytes(baseKey), keyBytes(peer)));
  return truncateBits(secret, length, 256, "ECDH");
}

function truncateBits(secret: Uint8Array, length: number | null, max: number, name: string): ArrayBuffer {
  if (length === null) return secret.slice().buffer as ArrayBuffer;
  if (length > max) throw new DOMException(`${name} can derive at most ${max} bits`, "OperationError");
  const out = secret.slice(0, Math.ceil(length / 8));
  if (length % 8 !== 0) out[out.length - 1] &= 0xff << (8 - (length % 8));
  return out.buffer as ArrayBuffer;
}

const HASH_BYTES: Record<string, number> = { "SHA-1": 20, "SHA-256": 32, "SHA-384": 48, "SHA-512": 64 };

/** HKDF (RFC 5869) on top of the native HMAC op. */
function hkdfDeriveBits(params: Record<string, unknown>, baseKey: CryptoKey, length: number | undefined): ArrayBuffer {
  if ((baseKey[_algorithm] as { name: string }).name !== "HKDF") {
    throw new DOMException("deriveBits with HKDF requires an HKDF key", "InvalidAccessError");
  }
  if (!(baseKey[_usages] as KeyUsage[]).includes("deriveBits")) {
    throw new DOMException("The key does not allow deriveBits", "InvalidAccessError");
  }
  const hash = hashName(params.hash, "HKDF");
  if (params.salt === undefined) throw new TypeError("HKDF: salt: Missing");
  if (params.info === undefined) throw new TypeError("HKDF: info: Missing");
  if (length === undefined || length === 0 || length % 8 !== 0) {
    throw new DOMException("HKDF: length must be a nonzero multiple of 8", "OperationError");
  }
  const size = HASH_BYTES[hash];
  if (length / 8 > 255 * size) throw new DOMException("HKDF: length is too long", "OperationError");
  let salt = toBytes(params.salt as ArrayBuffer | ArrayBufferView);
  if (salt.length === 0) salt = new Uint8Array(size);
  const info = toBytes(params.info as ArrayBuffer | ArrayBufferView);
  const prk = new Uint8Array(rawOpBytes("hmac-sign", hash, salt, keyBytes(baseKey)));
  const out = new Uint8Array(length / 8);
  let previous = new Uint8Array(0);
  for (let offset = 0, counter = 1; offset < out.length; counter++) {
    const input = new Uint8Array(previous.length + info.length + 1);
    input.set(previous);
    input.set(info, previous.length);
    input[input.length - 1] = counter;
    previous = new Uint8Array(rawOpBytes("hmac-sign", hash, prk, input));
    out.set(previous.subarray(0, Math.min(previous.length, out.length - offset)), offset);
    offset += previous.length;
  }
  return out.buffer as ArrayBuffer;
}

/** How many bits deriveKey must derive for a key of the given algorithm. */
function derivedKeyLength(derivedKeyType: Record<string, unknown>): number {
  const name = derivedKeyType.name as string;
  if (AES_ALGORITHMS.includes(name)) {
    const length = Number(derivedKeyType.length);
    if (![128, 192, 256].includes(length)) {
      throw new DOMException("AES key length must be 128, 192 or 256", "OperationError");
    }
    return length;
  }
  if (name === "HMAC") {
    if (derivedKeyType.length !== undefined) return Number(derivedKeyType.length);
    return hmacDefaultLength(hashName(derivedKeyType.hash, "HMAC"));
  }
  throw new DOMException(`deriveKey can't produce ${name} keys`, "NotSupportedError");
}

function normalizeAlgorithm(
  algorithm: AlgorithmIdentifier,
  operation: string,
): object {
  // If it's a string, convert to object with name property
  if (typeof algorithm === "string") {
    return { name: algorithm };
  }

  // If it's already an object, ensure it has a name property
  if (typeof algorithm === "object" && algorithm !== null) {
    const alg = algorithm as unknown as Record<string, unknown>;
    if (!alg.name || typeof alg.name !== "string") {
      throw new TypeError(
        `Algorithm: name: Missing or not a string`,
      );
    }
    // Return a copy to avoid mutation
    return { ...alg };
  }

  throw new TypeError("Algorithm: AlgorithmIdentifier: not a string or object");
}

function validateKeyUsages(
  usages: KeyUsage[],
  validUsages: KeyUsage[],
): void {
  for (const usage of usages) {
    if (!validUsages.includes(usage)) {
      throw new DOMException(
        `Unsupported key usage: ${usage}`,
        "SyntaxError",
      );
    }
  }
}

function usageIntersection(
  a: KeyUsage[],
  b: KeyUsage[],
): KeyUsage[] {
  return a.filter((usage) => b.includes(usage));
}

/**
 * SubtleCrypto interface providing low-level cryptographic primitives.
 * Following the Web Crypto API specification.
 */
const subtle = {
  /**
   * Generates a digest of the given data using the specified algorithm.
   *
   * @example
   * ```ts
   * const encoder = new TextEncoder();
   * const data = encoder.encode("Hello, World!");
   * const digest = await crypto.subtle.digest("SHA-256", data);
   * const hexString = Array.from(new Uint8Array(digest))
   *   .map(b => b.toString(16).padStart(2, '0')).join('');
   * console.log(hexString);
   * ```
   */
  async digest(
    algorithm: AlgorithmIdentifier,
    data: Uint8Array | ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'digest' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 2, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    data = webidl.converters.BufferSource(
      data,
      prefix,
      "Argument 2",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "digest");

    // Extract algorithm name for Rust FFI (Rust expects a simple string)
    const algorithmName =
      typeof normalizedAlgorithm === "object" && normalizedAlgorithm !== null ?
        (normalizedAlgorithm as any).name :
        String(normalizedAlgorithm);

    const result = __andromeda__.internal_subtle_digest(algorithmName, data);

    // Convert base64 result to ArrayBuffer
    if (typeof result === "string") {
      // Decode base64 to binary string
      const binaryString = atob(result);
      // Convert binary string to ArrayBuffer
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return bytes.buffer;
    }

    return result;
  },

  /**
   * Generates a new cryptographic key or key pair.
   *
   * @example
   * ```ts
   * const keyPair = await crypto.subtle.generateKey(
   *   { name: "RSA-PSS", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
   *   true,
   *   ["sign", "verify"]
   * );
   * ```
   */
  async generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey | CryptoKeyPair> {
    const prefix = "Failed to execute 'generateKey' on 'SubtleCrypto'";

    // Test converters one by one
    webidl.requiredArguments(3, 3, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );

    extractable = webidl.converters.boolean(extractable);
    keyUsages = webidl.createSequenceConverter(KeyUsage)(
      keyUsages,
      prefix,
      "Argument 3",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "generateKey");
    if (RAW_KEY_ALGORITHMS.includes((normalizedAlgorithm as { name: string }).name)) {
      return generateRawKey(normalizedAlgorithm as Record<string, unknown>, extractable, keyUsages);
    }

    // Extract algorithm name for Rust FFI (Rust expects a simple string)
    const algorithmName =
      typeof normalizedAlgorithm === "object" && normalizedAlgorithm !== null ?
        (normalizedAlgorithm as any).name :
        String(normalizedAlgorithm);

    const result = __andromeda__.internal_subtle_generateKey(
      algorithmName,
      extractable,
      keyUsages,
    );

    if (typeof result === "string") {
      const keyData = JSON.parse(result);
      return keyData; // Return the plain object for now
    }

    return result;
  },

  /**
   * Imports a key from external data.
   *
   * @example
   * ```ts
   * const key = await crypto.subtle.importKey(
   *   "raw",
   *   keyData,
   *   { name: "AES-GCM" },
   *   false,
   *   ["encrypt", "decrypt"]
   * );
   * ```
   */
  async importKey(
    format: KeyFormat,
    keyData: ArrayBuffer | Uint8Array | object,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey> {
    const prefix = "Failed to execute 'importKey' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 5, prefix);

    format = KeyFormat(format, prefix, "Argument 1");

    // For jwk format, keyData should be object; otherwise BufferSource
    if (format === "jwk") {
      keyData = webidl.converters.object(keyData, prefix, "Argument 2");
    } else {
      keyData = webidl.converters.BufferSource(keyData, prefix, "Argument 2");
    }

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 3",
    );
    extractable = webidl.converters.boolean(extractable);
    keyUsages = webidl.createSequenceConverter(KeyUsage)(
      keyUsages,
      prefix,
      "Argument 5",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "importKey");

    // A PBKDF2/HKDF key is just the input secret, so keep it as a JS-side CryptoKey
    const algorithmName = (normalizedAlgorithm as { name: string }).name;
    if (RAW_KEY_ALGORITHMS.includes(algorithmName)) {
      return importRawKey(
        format,
        keyData,
        normalizedAlgorithm as Record<string, unknown>,
        extractable,
        keyUsages,
      );
    }
    if (RAW_SECRET_ALGORITHMS.includes(algorithmName)) {
      if (format !== "raw") {
        throw new DOMException(
          `${algorithmName} keys can only be imported in "raw" format`,
          "NotSupportedError",
        );
      }
      // Per spec these keys are never extractable
      if (extractable) {
        throw new DOMException(
          `${algorithmName} keys must not be extractable`,
          "SyntaxError",
        );
      }
      validateKeyUsages(keyUsages, ["deriveBits", "deriveKey"]);
      return createRawCryptoKey(
        { name: algorithmName },
        toBytes(keyData as ArrayBuffer | ArrayBufferView),
        false,
        keyUsages,
      );
    }

    const result = __andromeda__.internal_subtle_importKey(
      format,
      keyData,
      normalizedAlgorithm,
      extractable,
      keyUsages,
    );

    return result;
  },

  /**
   * Exports a key to external format.
   *
   * @example
   * ```ts
   * const exportedKey = await crypto.subtle.exportKey("spki", publicKey);
   * ```
   */
  async exportKey(
    format: KeyFormat,
    key: CryptoKey,
  ): Promise<ArrayBuffer | object> {
    const prefix = "Failed to execute 'exportKey' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 2, prefix);

    format = KeyFormat(format, prefix, "Argument 1");
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    if (isRawKey(key)) return exportRawKey(format, key);

    const result = __andromeda__.internal_subtle_exportKey(format, key);

    return result;
  },

  /**
   * Encrypts data using the specified algorithm and key.
   *
   * @example
   * ```ts
   * const encoder = new TextEncoder();
   * const data = encoder.encode("Secret message");
   * const encrypted = await crypto.subtle.encrypt(
   *   { name: "AES-GCM", iv: crypto.getRandomValues(new Uint8Array(12)) },
   *   key,
   *   data
   * );
   * ```
   */
  async encrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'encrypt' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 3, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    data = webidl.converters.BufferSource(
      data,
      prefix,
      "Argument 3",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "encrypt");
    if ((normalizedAlgorithm as { name: string }).name === "AES-CTR") {
      return aesCtr(normalizedAlgorithm as Record<string, unknown>, key, toBytes(data), "encrypt");
    }
    if ((normalizedAlgorithm as { name: string }).name === "AES-GCM") {
      return aesGcm(normalizedAlgorithm as Record<string, unknown>, key, toBytes(data), "encrypt");
    }

    const result = __andromeda__.internal_subtle_encrypt(
      normalizedAlgorithm,
      key,
      data,
    );

    return result;
  },

  /**
   * Decrypts data using the specified algorithm and key.
   *
   * @example
   * ```ts
   * const decrypted = await crypto.subtle.decrypt(
   *   { name: "AES-GCM", iv: savedIv },
   *   key,
   *   encryptedData
   * );
   * const decoder = new TextDecoder();
   * const decryptedText = decoder.decode(decrypted);
   * ```
   */
  async decrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'decrypt' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 3, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    data = webidl.converters.BufferSource(
      data,
      prefix,
      "Argument 3",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "decrypt");
    if ((normalizedAlgorithm as { name: string }).name === "AES-CTR") {
      return aesCtr(normalizedAlgorithm as Record<string, unknown>, key, toBytes(data), "decrypt");
    }
    if ((normalizedAlgorithm as { name: string }).name === "AES-GCM") {
      return aesGcm(normalizedAlgorithm as Record<string, unknown>, key, toBytes(data), "decrypt");
    }

    const result = __andromeda__.internal_subtle_decrypt(
      normalizedAlgorithm,
      key,
      data,
    );

    return result;
  },

  /**
   * Creates a digital signature for data using the specified algorithm and key.
   *
   * @example
   * ```ts
   * const encoder = new TextEncoder();
   * const message = encoder.encode("Document to sign");
   * const signature = await crypto.subtle.sign(
   *   "RSA-PSS",
   *   privateKey,
   *   message
   * );
   * const hexString = Array.from(new Uint8Array(signature))
   *   .map(b => b.toString(16).padStart(2, '0')).join('');
   * console.log("Signature:", hexString);
   * ```
   */
  async sign(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'sign' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 3, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    data = webidl.converters.BufferSource(
      data,
      prefix,
      "Argument 3",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "sign");
    const signName = (normalizedAlgorithm as { name: string }).name;
    if (signName === "HMAC") {
      requireUsage(key, "sign", "HMAC");
      const hash = (key[_algorithm] as { hash: { name: string } }).hash.name;
      return rawOpBytes("hmac-sign", hash, keyBytes(key), toBytes(data));
    }
    if (signName === "Ed25519") {
      requireUsage(key, "sign", "Ed25519");
      if (key[_type] !== "private") {
        throw new DOMException("Signing needs a private key", "InvalidAccessError");
      }
      return rawOpBytes("ed25519-sign", keyBytes(key), toBytes(data));
    }
    if (signName === "ECDSA") {
      return ecdsaSign(normalizedAlgorithm as Record<string, unknown>, key, toBytes(data));
    }

    const result = __andromeda__.internal_subtle_sign(
      normalizedAlgorithm,
      key,
      data,
    );

    return result;
  },

  /**
   * Verifies a digital signature using the specified algorithm and key.
   * @example
   * ```ts
   * const isValid = await crypto.subtle.verify(
   *   "RSA-PSS",
   *   publicKey,
   *   signature,
   *   data
   * );
   * ```
   */
  async verify(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    signature: Uint8Array | ArrayBuffer,
    data: Uint8Array | ArrayBuffer,
  ): Promise<boolean> {
    const prefix = "Failed to execute 'verify' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 4, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    signature = webidl.converters.BufferSource(
      signature,
      prefix,
      "Argument 3",
    );
    data = webidl.converters.BufferSource(
      data,
      prefix,
      "Argument 4",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "verify");
    const verifyName = (normalizedAlgorithm as { name: string }).name;
    if (verifyName === "HMAC") {
      requireUsage(key, "verify", "HMAC");
      const hash = (key[_algorithm] as { hash: { name: string } }).hash.name;
      return rawOp("hmac-verify", hash, keyBytes(key), toBytes(data), toBytes(signature)) === "1";
    }
    if (verifyName === "Ed25519") {
      requireUsage(key, "verify", "Ed25519");
      if (key[_type] !== "public") {
        throw new DOMException("Verifying needs a public key", "InvalidAccessError");
      }
      return rawOp("ed25519-verify", keyBytes(key), toBytes(data), toBytes(signature)) === "1";
    }
    if (verifyName === "ECDSA") {
      return ecdsaVerify(normalizedAlgorithm as Record<string, unknown>, key, toBytes(signature), toBytes(data));
    }

    const result = __andromeda__.internal_subtle_verify(
      normalizedAlgorithm,
      key,
      signature,
      data,
    );

    return result;
  },

  /**
   * Derives a new key from an existing key using the specified algorithm.
   *
   * @example
   * ```ts
   * const derivedKey = await crypto.subtle.deriveKey(
   *   { name: "ECDH", public: publicKey },
   *   privateKey,
   *   { name: "AES-GCM", length: 256 },
   *   false,
   *   ["encrypt", "decrypt"]
   * );
   * ```
   */
  async deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey> {
    const prefix = "Failed to execute 'deriveKey' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 5, prefix);

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    baseKey = CryptoKeyConverter(baseKey, prefix, "Argument 2");
    derivedKeyType = AlgorithmIdentifierConverter(
      derivedKeyType,
      prefix,
      "Argument 3",
    );
    extractable = webidl.converters.boolean(extractable);
    keyUsages = webidl.createSequenceConverter(KeyUsage)(
      keyUsages,
      prefix,
      "Argument 5",
    );

    // Normalize algorithms
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "deriveKey");
    const normalizedDerivedKeyType = normalizeAlgorithm(
      derivedKeyType,
      "get key length",
    );

    const baseName = (normalizedAlgorithm as { name: string }).name;
    if (!["ECDH", "X25519", "HKDF", "PBKDF2"].includes(baseName)) {
      throw new DOMException(`deriveKey doesn't support ${baseName}`, "NotSupportedError");
    }
    if (!(baseKey[_usages] as KeyUsage[]).includes("deriveKey")) {
      throw new DOMException("The key does not allow deriveKey", "InvalidAccessError");
    }
    const length = derivedKeyLength(normalizedDerivedKeyType as Record<string, unknown>);
    // deriveBits checks for the deriveBits usage, which deriveKey doesn't require. Its
    // checks run synchronously inside the call, so the usages are restored before any await.
    const usages = baseKey[_usages] as KeyUsage[];
    baseKey[_usages] = [...usages, "deriveBits"];
    let pending: Promise<ArrayBuffer>;
    try {
      pending = subtle.deriveBits(normalizedAlgorithm as AlgorithmIdentifier, baseKey, length);
    } finally {
      baseKey[_usages] = usages;
    }
    const bits = await pending;
    return await subtle.importKey(
      "raw",
      bits,
      normalizedDerivedKeyType as AlgorithmIdentifier,
      extractable,
      keyUsages,
    ) as CryptoKey;
  },

  /**
   * Derives bits from an existing key using the specified algorithm.
   *
   * @example
   * ```ts
   * const derivedBits = await crypto.subtle.deriveBits(
   *   { name: "ECDH", public: publicKey },
   *   privateKey,
   *   256
   * );
   * ```
   */
  async deriveBits(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    length?: number,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'deriveBits' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 2, prefix);
    // `length` is nullable for X25519, and the unsigned long conversion would turn null into 0
    const lengthWasNull = length === undefined || length === null;

    algorithm = AlgorithmIdentifierConverter(
      algorithm,
      prefix,
      "Argument 1",
    );
    baseKey = CryptoKeyConverter(baseKey, prefix, "Argument 2");

    if (length !== undefined) {
      length = webidl.converters["unsigned long"](
        length,
        prefix,
        "Argument 3",
      );
    }

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(algorithm, "deriveBits");
    if ((normalizedAlgorithm as { name: string }).name === "X25519") {
      return x25519DeriveBits(
        normalizedAlgorithm as Record<string, unknown>,
        baseKey,
        lengthWasNull ? null : length!,
      );
    }
    if ((normalizedAlgorithm as { name: string }).name === "ECDH") {
      return ecdhDeriveBits(
        normalizedAlgorithm as Record<string, unknown>,
        baseKey,
        lengthWasNull ? null : length!,
      );
    }
    if ((normalizedAlgorithm as { name: string }).name === "HKDF") {
      return hkdfDeriveBits(normalizedAlgorithm as Record<string, unknown>, baseKey, length);
    }

    const params = normalizedAlgorithm as {
      name: string;
      salt?: ArrayBuffer | ArrayBufferView;
      iterations?: number;
      hash?: string | { name: string };
    };
    if (params.name === "PBKDF2") {
      if (baseKey.algorithm === null ||
        (baseKey.algorithm as { name?: string }).name !== "PBKDF2"
      ) {
        throw new DOMException(
          "deriveBits with PBKDF2 requires a PBKDF2 key",
          "InvalidAccessError",
        );
      }
      if (!baseKey.usages.includes("deriveBits")) {
        throw new DOMException(
          "The key does not allow deriveBits",
          "InvalidAccessError",
        );
      }
      if (params.salt === undefined) {
        throw new TypeError("PBKDF2: salt: Missing");
      }
      if (typeof params.iterations !== "number" || params.iterations < 1) {
        throw new TypeError("PBKDF2: iterations: must be a positive integer");
      }
      // `length` is in bits and must be a nonzero multiple of 8
      if (length === undefined || length === 0) {
        throw new DOMException(
          "PBKDF2: length must be a nonzero multiple of 8",
          "OperationError",
        );
      }
      if (length % 8 !== 0) {
        throw new DOMException(
          "PBKDF2: length must be a multiple of 8",
          "OperationError",
        );
      }
      const hash = typeof params.hash === "string" ?
        params.hash :
        (params.hash as { name: string } | undefined)?.name;
      if (hash === undefined) throw new TypeError("PBKDF2: hash: Missing");

      const derived = __andromeda__.internal_subtle_pbkdf2(
        hash,
        bytesToBase64((baseKey as unknown as Record<symbol, Uint8Array>)[_handle]),
        bytesToBase64(toBytes(params.salt)),
        params.iterations,
        length / 8,
      );
      return base64ToBytes(derived as unknown as string).buffer;
    }

    const result = __andromeda__.internal_subtle_deriveBits(
      normalizedAlgorithm,
      baseKey,
      length,
    );

    return result;
  },

  /**
   * Wraps a key using another key for secure transport or storage.
   *
   * @example
   * ```ts
   * const wrappedKey = await crypto.subtle.wrapKey(
   *   "raw",
   *   keyToWrap,
   *   wrappingKey,
   *   "AES-KW"
   * );
   * ```
   */
  async wrapKey(
    format: KeyFormat,
    key: CryptoKey,
    wrappingKey: CryptoKey,
    wrapAlgorithm: AlgorithmIdentifier,
  ): Promise<ArrayBuffer> {
    const prefix = "Failed to execute 'wrapKey' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 4, prefix);

    format = KeyFormat(format, prefix, "Argument 1");
    key = CryptoKeyConverter(key, prefix, "Argument 2");
    wrappingKey = CryptoKeyConverter(wrappingKey, prefix, "Argument 3");
    wrapAlgorithm = AlgorithmIdentifierConverter(
      wrapAlgorithm,
      prefix,
      "Argument 4",
    );

    // Normalize algorithm
    const normalizedAlgorithm = normalizeAlgorithm(wrapAlgorithm, "wrapKey");

    const result = __andromeda__.internal_subtle_wrapKey(
      format,
      key,
      wrappingKey,
      normalizedAlgorithm,
    );

    return result;
  },

  /**
   * Unwraps a key that was previously wrapped for secure transport or storage.
   *
   * @example
   * ```ts
   * const unwrappedKey = await crypto.subtle.unwrapKey(
   *   "raw",
   *   wrappedKeyData,
   *   unwrappingKey,
   *   "AES-KW",
   *   { name: "AES-GCM" },
   *   true,
   *   ["encrypt", "decrypt"]
   * );
   * ```
   */
  async unwrapKey(
    format: KeyFormat,
    wrappedKey: ArrayBuffer | Uint8Array,
    unwrappingKey: CryptoKey,
    unwrapAlgorithm: AlgorithmIdentifier,
    unwrappedKeyAlgorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey> {
    const prefix = "Failed to execute 'unwrapKey' on 'SubtleCrypto'";
    webidl.requiredArguments(arguments.length, 7, prefix);

    format = KeyFormat(format, prefix, "Argument 1");
    wrappedKey = webidl.converters.BufferSource(
      wrappedKey,
      prefix,
      "Argument 2",
    );
    unwrappingKey = CryptoKeyConverter(unwrappingKey, prefix, "Argument 3");
    unwrapAlgorithm = AlgorithmIdentifierConverter(
      unwrapAlgorithm,
      prefix,
      "Argument 4",
    );
    unwrappedKeyAlgorithm = AlgorithmIdentifierConverter(
      unwrappedKeyAlgorithm,
      prefix,
      "Argument 5",
    );
    extractable = webidl.converters.boolean(extractable);
    keyUsages = webidl.createSequenceConverter(KeyUsage)(
      keyUsages,
      prefix,
      "Argument 7",
    );

    // Normalize algorithms
    const normalizedUnwrapAlgorithm = normalizeAlgorithm(
      unwrapAlgorithm,
      "unwrapKey",
    );
    const normalizedUnwrappedKeyAlgorithm = normalizeAlgorithm(
      unwrappedKeyAlgorithm,
      "get key length",
    );

    const result = __andromeda__.internal_subtle_unwrapKey(
      format,
      wrappedKey,
      unwrappingKey,
      normalizedUnwrapAlgorithm,
      normalizedUnwrappedKeyAlgorithm,
      extractable,
      keyUsages,
    );

    return result;
  },
};

/**
 * Crypto interface providing access to cryptographically strong random values
 * and cryptographic primitives. Following the Web Crypto API specification.
 */
const crypto = {
  /**
   * SubtleCrypto interface for low-level cryptographic operations.
   */
  subtle,
  /**
   * Fills the passed array with cryptographically strong random values.
   *
   * @example
   * ```ts
   * const buffer = new Uint8Array(16);
   * crypto.getRandomValues(buffer);
   * console.log(buffer); // [random values]
   * ```
   */ getRandomValues<T extends Uint8Array | Uint16Array | Uint32Array>(
    array: T,
  ): T {
    // Get cryptographically secure random data from Rust
    const randomDataBase64 = __andromeda__.internal_crypto_getRandomValues(
      array,
    ) as string;

    // Decode base64 to get the random bytes
    const randomBytes = atob(randomDataBase64);

    // Fill the array with the secure random data
    for (let i = 0; i < array.length; i++) {
      const byteIndex = i % randomBytes.length;

      if (array instanceof Uint8Array) {
        array[i] = randomBytes.charCodeAt(byteIndex);
      } else if (array instanceof Uint16Array) {
        const byte1 = randomBytes.charCodeAt(
          (byteIndex * 2) % randomBytes.length,
        );
        const byte2 = randomBytes.charCodeAt(
          (byteIndex * 2 + 1) % randomBytes.length,
        );
        array[i] = (byte1 << 8) | byte2;
      } else if (array instanceof Uint32Array) {
        const byte1 = randomBytes.charCodeAt(
          (byteIndex * 4) % randomBytes.length,
        );
        const byte2 = randomBytes.charCodeAt(
          (byteIndex * 4 + 1) % randomBytes.length,
        );
        const byte3 = randomBytes.charCodeAt(
          (byteIndex * 4 + 2) % randomBytes.length,
        );
        const byte4 = randomBytes.charCodeAt(
          (byteIndex * 4 + 3) % randomBytes.length,
        );
        array[i] = (byte1 << 24) | (byte2 << 16) | (byte3 << 8) | byte4;
      }
    }

    return array;
  },

  /**
   * Generates a new UUID (Universally Unique Identifier) string.
   *
   * @example
   * ```ts
   * const uuid = crypto.randomUUID();
   * console.log(uuid); // "f47ac10b-58cc-4372-a567-0e02b2c3d479"
   * ```
   */
  randomUUID(): string {
    return __andromeda__.internal_crypto_randomUUID();
  },
};

// @ts-ignore globalThis is not readonly
globalThis.crypto = crypto;
// @ts-ignore globalThis is not readonly
globalThis.CryptoKey = CryptoKey;
