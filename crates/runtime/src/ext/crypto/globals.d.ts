// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Key formats supported by the Web Crypto API
 */
// @ts-ignore Deno type issues
type KeyFormat = "raw" | "spki" | "pkcs8" | "jwk";

/**
 * Key types
 */
// @ts-ignore Deno type issues
type KeyType = "public" | "private" | "secret";

/**
 * Key usages
 */
// @ts-ignore Deno type issues
type KeyUsage =
  | "encrypt"
  | "decrypt"
  | "sign"
  | "verify"
  | "deriveKey"
  | "deriveBits"
  | "wrapKey"
  | "unwrapKey";

/**
 * Hash algorithm identifiers
 */
// @ts-ignore Deno type issues
type HashAlgorithmIdentifier =
  | AlgorithmIdentifier
  | "SHA-1"
  | "SHA-256"
  | "SHA-384"
  | "SHA-512";

/**
 * Algorithm identifier
 */
// @ts-ignore Deno type issues
type AlgorithmIdentifier = string | Algorithm;

/**
 * Base algorithm interface
 */
interface Algorithm {
  name: string;
}

/**
 * JSON Web Key interface
 */
interface JsonWebKey {
  alg?: string;
  crv?: string;
  d?: string;
  dp?: string;
  dq?: string;
  e?: string;
  ext?: boolean;
  k?: string;
  key_ops?: string[];
  kty?: string;
  n?: string;
  oth?: RsaOtherPrimesInfo[];
  p?: string;
  q?: string;
  qi?: string;
  use?: string;
  x?: string;
  y?: string;
}

/**
 * RSA other primes info
 */
interface RsaOtherPrimesInfo {
  d?: string;
  r?: string;
  t?: string;
}

/**
 * CryptoKey interface
 */
interface CryptoKey {
  readonly algorithm: KeyAlgorithm;
  readonly extractable: boolean;
  readonly type: KeyType;
  readonly usages: KeyUsage[];
}

/**
 * CryptoKeyPair interface
 */
interface CryptoKeyPair {
  // @ts-ignore Deno type issues
  readonly privateKey: CryptoKey;
  // @ts-ignore Deno type issues
  readonly publicKey: CryptoKey;
}

/**
 * Key algorithm interface
 */
interface KeyAlgorithm {
  name: string;
}

/**
 * AES key generation parameters
 */
interface AesKeyGenParams extends Algorithm {
  name: "AES-CTR" | "AES-CBC" | "AES-GCM";
  // @ts-ignore Deno type issues
  length: 128 | 192 | 256;
}

/**
 * AES-CTR parameters
 */
interface AesCtrParams extends Algorithm {
  name: "AES-CTR";
  counter: BufferSource;
  length: number;
}

/**
 * AES-CBC parameters
 */
interface AesCbcParams extends Algorithm {
  name: "AES-CBC";
  iv: BufferSource;
}

/**
 * AES-GCM parameters
 */
interface AesGcmParams extends Algorithm {
  name: "AES-GCM";
  iv: BufferSource;
  additionalData?: BufferSource;
  tagLength?: number;
}

/**
 * RSA hashed key generation parameters
 */
interface RsaHashedKeyGenParams extends Algorithm {
  name: "RSASSA-PKCS1-v1_5" | "RSA-PSS" | "RSA-OAEP";
  modulusLength: number;
  publicExponent: Uint8Array;
  hash: HashAlgorithmIdentifier;
}

/**
 * RSA PKCS#1 v1.5 parameters
 */
interface RsaPkcs1v15Params extends Algorithm {
  name: "RSASSA-PKCS1-v1_5";
}

/**
 * RSA-PSS parameters
 */
interface RsaPssParams extends Algorithm {
  name: "RSA-PSS";
  saltLength: number;
}

/**
 * RSA-OAEP parameters
 */
interface RsaOaepParams extends Algorithm {
  name: "RSA-OAEP";
  // @ts-ignore Deno type issues
  label?: BufferSource;
}

/**
 * HMAC key generation parameters
 */
interface HmacKeyGenParams extends Algorithm {
  name: "HMAC";
  hash: HashAlgorithmIdentifier;
  length?: number;
}

/**
 * HMAC parameters
 */
interface HmacParams extends Algorithm {
  name: "HMAC";
}

/**
 * EC key generation parameters
 */
interface EcKeyGenParams extends Algorithm {
  name: "ECDSA" | "ECDH";
  namedCurve: string;
}

/**
 * ECDSA parameters
 */
interface EcdsaParams extends Algorithm {
  name: "ECDSA";
  hash: HashAlgorithmIdentifier;
}

/**
 * ECDH key derivation parameters
 */
interface EcdhKeyDeriveParams extends Algorithm {
  name: "ECDH";
  public: CryptoKey;
}

/**
 * PBKDF2 parameters
 */
interface Pbkdf2Params extends Algorithm {
  name: "PBKDF2";
  salt: BufferSource;
  iterations: number;
  hash: HashAlgorithmIdentifier;
}

/**
 * SubtleCrypto interface providing low-level cryptographic primitives
 * following the W3C Web Crypto API specification
 */
interface SubtleCrypto {
  /**
   * Decrypts data using the specified algorithm and key
   */
  decrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Derives a key from a base key using the specified algorithm
   */
  deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Derives bits from a base key using the specified algorithm
   */
  deriveBits(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    length: number,
  ): Promise<ArrayBuffer>;

  /**
   * Computes a digest of the given data using the specified algorithm
   */
  digest(
    algorithm: AlgorithmIdentifier,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Encrypts data using the specified algorithm and key
   */
  encrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Exports a key in the specified format
   */
  exportKey(format: "jwk", key: CryptoKey): Promise<JsonWebKey>;
  exportKey(
    format: Exclude<KeyFormat, "jwk">,
    key: CryptoKey,
  ): Promise<ArrayBuffer>;
  exportKey(
    format: KeyFormat,
    key: CryptoKey,
  ): Promise<JsonWebKey | ArrayBuffer>;

  /**
   * Generates a key or key pair using the specified algorithm
   */
  generateKey(
    algorithm: RsaHashedKeyGenParams | EcKeyGenParams,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKeyPair>;
  generateKey(
    algorithm: AesKeyGenParams | HmacKeyGenParams | Pbkdf2Params,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKeyPair | CryptoKey>;

  /**
   * Imports a key from external data
   */
  importKey(
    format: "jwk",
    keyData: JsonWebKey,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  importKey(
    format: Exclude<KeyFormat, "jwk">,
    keyData: BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;
  importKey(
    format: KeyFormat,
    keyData: JsonWebKey | BufferSource,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Signs data using the specified algorithm and key
   */
  sign(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: BufferSource,
  ): Promise<ArrayBuffer>;

  /**
   * Unwraps a wrapped key
   */
  unwrapKey(
    format: KeyFormat,
    wrappedKey: BufferSource,
    unwrappingKey: CryptoKey,
    unwrapAlgorithm: AlgorithmIdentifier,
    unwrappedKeyAlgorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): Promise<CryptoKey>;

  /**
   * Verifies a signature using the specified algorithm and key
   */
  verify(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    signature: BufferSource,
    data: BufferSource,
  ): Promise<boolean>;

  /**
   * Wraps a key using the specified algorithm
   */
  wrapKey(
    format: KeyFormat,
    key: CryptoKey,
    wrappingKey: CryptoKey,
    wrapAlgorithm: AlgorithmIdentifier,
  ): Promise<ArrayBuffer>;
}

/**
 * Crypto interface following the W3C Web Crypto API specification
 */
interface Crypto {
  /**
   * The SubtleCrypto interface provides access to common cryptographic primitives
   */
  readonly subtle: SubtleCrypto;

  /**
   * Returns a cryptographically secure random UUID string
   */
  randomUUID(): string;

  /**
   * Fills the given typed array with cryptographically secure random values
   */
  getRandomValues<
    T extends
      | Int8Array
      | Uint8Array
      | Uint8ClampedArray
      | Int16Array
      | Uint16Array
      | Int32Array
      | Uint32Array
      | BigInt64Array
      | BigUint64Array,
  >(array: T): T;
}

/**
 * Global crypto instance following the W3C Web Crypto API specification
 */
// @ts-ignore Deno type issues
declare const crypto: Crypto;
