// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

declare namespace __andromeda__ {
  export function internal_crypto_getRandomValues<
    T extends Uint8Array | Uint16Array | Uint32Array,
  >(array: T): string;
  export function internal_crypto_randomUUID(): string;
  export function internal_subtle_digest(
    algorithm: AlgorithmIdentifier,
    data: Uint8Array | ArrayBuffer,
  ): ArrayBuffer;
  export function internal_subtle_generateKey(
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): CryptoKey | CryptoKeyPair;
  export function internal_subtle_importKey(
    format: KeyFormat,
    keyData: ArrayBuffer | Uint8Array | object,
    algorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): CryptoKey;
  export function internal_subtle_exportKey(
    format: KeyFormat,
    key: CryptoKey,
  ): ArrayBuffer | object;
  export function internal_subtle_encrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): ArrayBuffer;
  export function internal_subtle_decrypt(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): ArrayBuffer;
  export function internal_subtle_sign(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    data: Uint8Array | ArrayBuffer,
  ): ArrayBuffer;
  export function internal_subtle_verify(
    algorithm: AlgorithmIdentifier,
    key: CryptoKey,
    signature: Uint8Array | ArrayBuffer,
    data: Uint8Array | ArrayBuffer,
  ): boolean;

  /**
   * Derives a new key from an existing key.
   */
  export function internal_subtle_deriveKey(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    derivedKeyType: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): CryptoKey;

  /**
   * Derives bits from an existing key.
   */
  export function internal_subtle_deriveBits(
    algorithm: AlgorithmIdentifier,
    baseKey: CryptoKey,
    length?: number,
  ): ArrayBuffer;

  /**
   * Wraps a key using another key.
   */
  export function internal_subtle_wrapKey(
    format: KeyFormat,
    key: CryptoKey,
    wrappingKey: CryptoKey,
    wrapAlgorithm: AlgorithmIdentifier,
  ): ArrayBuffer;

  /**
   * Unwraps a key that was previously wrapped.
   */
  export function internal_subtle_unwrapKey(
    format: KeyFormat,
    wrappedKey: ArrayBuffer | Uint8Array,
    unwrappingKey: CryptoKey,
    unwrapAlgorithm: AlgorithmIdentifier,
    unwrappedKeyAlgorithm: AlgorithmIdentifier,
    extractable: boolean,
    keyUsages: KeyUsage[],
  ): CryptoKey;

  /**
   * Creates a new CryptoKey object.
   */
  export function internal_cryptokey_create(
    type: KeyType,
    extractable: boolean,
    algorithm: KeyAlgorithm,
    usages: KeyUsage[],
    handle: unknown,
  ): CryptoKey;

  /**
   * Gets the type of a CryptoKey.
   */
  export function internal_cryptokey_get_type(key: CryptoKey): KeyType;

  /**
   * Gets the extractable property of a CryptoKey.
   */
  export function internal_cryptokey_get_extractable(key: CryptoKey): boolean;

  /**
   * Gets the algorithm of a CryptoKey.
   */
  export function internal_cryptokey_get_algorithm(
    key: CryptoKey,
  ): KeyAlgorithm;

  /**
   * Gets the usages of a CryptoKey.
   */
  export function internal_cryptokey_get_usages(key: CryptoKey): KeyUsage[];

  /**
   * Creates an ArrayBuffer from bytes.
   */
  export function internal_crypto_create_array_buffer(
    bytes: Uint8Array,
  ): ArrayBuffer;

  /**
   * Gets bytes from an ArrayBuffer or TypedArray.
   */
  export function internal_crypto_get_buffer_bytes(
    buffer: ArrayBuffer | Uint8Array,
  ): Uint8Array;
}
