// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// deno-lint-ignore-file no-explicit-any

declare function atob(input: string): string;
declare function btoa(input: string): string;

/**
 * Options for structuredClone function
 */
interface StructuredSerializeOptions {
  /**
   * An array of transferable objects that will be transferred rather than cloned.
   * The objects will be rendered unusable in the sending context after the transfer.
   */
  // @ts-ignore Deno type issues
  transfer?: any[];
}

/**
 * Creates a deep clone of a given value using the structured clone algorithm.
 *
 * The structured clone algorithm copies complex JavaScript objects. It supports many built-in
 * data types and can handle circular references. However, it cannot clone functions, symbols,
 * or certain platform objects.
 *
 * @param value The object to be cloned
 * @param options Options for the cloning operation, including transferable objects
 * @returns A deep clone of the original value
 * @throws DataCloneError if the value cannot be cloned
 *
 * @example
 * ```ts
 * // Clone a simple object
 * const original = { a: 1, b: [2, 3] };
 * const cloned = structuredClone(original);
 *
 * // Clone with circular references
 * const circular = { self: null };
 * circular.self = circular;
 * const clonedCircular = structuredClone(circular);
 *
 * // Transfer an ArrayBuffer (makes original unusable)
 * const buffer = new ArrayBuffer(8);
 * const transferred = structuredClone(buffer, { transfer: [buffer] });
 * ```
 */
declare function structuredClone<T = any>(
  value: T,
  options?: StructuredSerializeOptions,
): T;

/**
 * TextEncoder interface for encoding strings to UTF-8 bytes
 */
// @ts-ignore Deno type issues
interface TextEncoder {
  /**
   * The encoding name, always "utf-8"
   */
  readonly encoding: string;

  /**
   * Encodes a string into a Uint8Array of UTF-8 bytes
   * @param input The string to encode
   */
  encode(input?: string): Uint8Array;

  /**
   * Encodes a string into a Uint8Array of UTF-8 bytes with streaming support
   * @param source The string to encode
   * @param options Encoding options
   */
  encodeInto(
    source: string,
    destination: Uint8Array,
  ): TextEncoderEncodeIntoResult;
}

/**
 * Result of TextEncoder.encodeInto operation
 */
interface TextEncoderEncodeIntoResult {
  /**
   * Number of UTF-16 code units read from the source
   */
  read: number;

  /**
   * Number of bytes written to the destination
   */
  written: number;
}

/**
 * TextDecoder interface for decoding UTF-8 bytes to strings
 */
// @ts-ignore Deno type issues
interface TextDecoder {
  /**
   * The encoding name
   */
  readonly encoding: string;

  /**
   * Whether the decoder will throw on invalid sequences
   */
  readonly fatal: boolean;

  /**
   * Whether the decoder ignores BOM
   */
  readonly ignoreBOM: boolean;

  /**
   * Decodes a buffer into a string
   * @param input The buffer to decode
   * @param options Decoding options
   */
  decode(input?: BufferSource, options?: TextDecodeOptions): string;
}

/**
 * Options for TextDecoder.decode
 */
interface TextDecodeOptions {
  /**
   * Whether the decoder should continue decoding in subsequent calls
   */
  stream?: boolean;
}

/**
 * Constructor options for TextDecoder
 */
interface TextDecoderOptions {
  /**
   * Whether to throw on invalid sequences
   */
  fatal?: boolean;

  /**
   * Whether to ignore BOM
   */
  ignoreBOM?: boolean;
}

/**
 * TextEncoder constructor
 */
// @ts-ignore Deno type issues
declare const TextEncoder: {
  new (): TextEncoder;
};

/**
 * TextDecoder constructor
 */
// @ts-ignore Deno type issues
declare const TextDecoder: {
  new (label?: string, options?: TextDecoderOptions): TextDecoder;
};

/**
 * Buffer source types for crypto operations
 */
// @ts-ignore Deno type issues
type BufferSource = ArrayBufferView | ArrayBuffer;

/**
 * Andromeda Performance Entry interface
 * Base interface for all performance timeline entries
 */
interface AndromedaPerformanceEntry {
  readonly name: string;
  readonly entryType: string;
  readonly startTime: number;
  readonly duration: number;
}

/**
 * Andromeda Performance Mark interface
 * Represents a named timestamp in the performance timeline
 */
interface AndromedaPerformanceMark extends AndromedaPerformanceEntry {
  readonly entryType: "mark";
  readonly duration: 0;
  readonly detail?: unknown;
}

/**
 * Andromeda Performance Measure interface
 * Represents a time measurement between two marks or timestamps
 */
interface AndromedaPerformanceMeasure extends AndromedaPerformanceEntry {
  readonly entryType: "measure";
  readonly detail?: unknown;
}

/**
 * Andromeda Performance mark options
 */
interface AndromedaPerformanceMarkOptions {
  detail?: unknown;
  startTime?: number;
}

/**
 * Andromeda Performance measure options
 */
interface AndromedaPerformanceMeasureOptions {
  start?: string | number;
  end?: string | number;
  detail?: unknown;
  duration?: number;
}

/**
 * Andromeda Performance interface
 * Provides high-resolution time measurements and performance monitoring
 */
interface AndromedaPerformance {
  /**
   * Returns a high-resolution timestamp in milliseconds
   */
  now(): number;

  /**
   * Returns the time origin (when the performance measurement started)
   */
  readonly timeOrigin: number;

  /**
   * Creates a named timestamp in the performance timeline
   */
  mark(
    markName: string,
    markOptions?: AndromedaPerformanceMarkOptions,
  ): AndromedaPerformanceMark;

  /**
   * Creates a named timestamp between two marks or times
   */
  measure(
    measureName: string,
    startOrMeasureOptions?: string | AndromedaPerformanceMeasureOptions,
    endMark?: string,
  ): AndromedaPerformanceMeasure;

  /**
   * Removes performance marks from the timeline
   */
  clearMarks(markName?: string): void;

  /**
   * Removes performance measures from the timeline
   */
  clearMeasures(measureName?: string): void;

  /**
   * Returns a list of all performance entries
   */
  getEntries(): AndromedaPerformanceEntry[];

  /**
   * Returns a list of performance entries by type
   */
  getEntriesByType(type: string): AndromedaPerformanceEntry[];

  /**
   * Returns a list of performance entries by name
   */
  getEntriesByName(name: string, type?: string): AndromedaPerformanceEntry[];

  /**
   * Converts the Performance object to a JSON representation
   */
  toJSON(): object;
}

/**
 * Global performance instance following the W3C High Resolution Time API
 */
// @ts-ignore Deno type issues
declare const performance: AndromedaPerformance;

/**
 * AbortSignal interface following the WHATWG DOM Standard
 * https://dom.spec.whatwg.org/#interface-abortsignal
 */
// @ts-ignore Deno type issues
interface AbortSignal extends EventTarget {
  /** Returns true if the signal has been aborted */
  readonly aborted: boolean;

  /** Returns the abort reason if the signal has been aborted */
  readonly reason: any;

  /** Throws the abort reason if the signal has been aborted */
  throwIfAborted(): void;

  /** Event handler for 'abort' events */
  onabort: ((this: AbortSignal, ev: Event) => any) | null;
}

interface AbortSignalEventMap {
  "abort": Event;
}

// @ts-ignore Deno type issues
interface AbortSignal {
  addEventListener<K extends keyof AbortSignalEventMap>(
    type: K,
    listener: (this: AbortSignal, ev: AbortSignalEventMap[K]) => any,
    options?: boolean | AddEventListenerOptions,
  ): void;
  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener<K extends keyof AbortSignalEventMap>(
    type: K,
    listener: (this: AbortSignal, ev: AbortSignalEventMap[K]) => any,
    options?: boolean | EventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

// @ts-ignore Deno type issues
declare const AbortSignal: {
  prototype: AbortSignal;
  new (): AbortSignal;

  /** Creates an already aborted AbortSignal */
  abort(reason?: any): AbortSignal;

  /** Creates an AbortSignal that will be aborted after the specified timeout */
  timeout(milliseconds: number): AbortSignal;

  /** Creates an AbortSignal that will be aborted when any of the provided signals are aborted */
  any(signals: AbortSignal[]): AbortSignal;
};

/**
 * AbortController interface following the WHATWG DOM Standard
 * https://dom.spec.whatwg.org/#interface-abortcontroller
 */
// @ts-ignore Deno type issues
interface AbortController {
  /** The AbortSignal associated with this controller */
  readonly signal: AbortSignal;

  /** Aborts the associated signal */
  abort(reason?: any): void;
}

// @ts-ignore Deno type issues
declare const AbortController: {
  prototype: AbortController;
  new (): AbortController;
};

/**
 * Options for addEventListener that includes AbortSignal support
 */
interface AddEventListenerOptions extends EventListenerOptions {
  once?: boolean;
  passive?: boolean;
  signal?: AbortSignal;
}

/**
 * Brand information for User-Agent Client Hints
 */
interface UADataValues {
  brand: string;
  version: string;
}

/**
 * High entropy values for User-Agent Client Hints
 */
interface UAHighEntropyValues {
  architecture?: string;
  bitness?: string;
  brands?: UADataValues[];
  fullVersionList?: UADataValues[];
  mobile?: boolean;
  model?: string;
  platform?: string;
  platformVersion?: string;
  wow64?: boolean;
  formFactor?: string;
}

/**
 * NavigatorUAData interface for User-Agent Client Hints
 * https://developer.mozilla.org/en-US/docs/Web/API/NavigatorUAData
 */
interface NavigatorUAData {
  /** Returns an array of brand information containing the browser name and version */
  readonly brands: UADataValues[];

  /** Returns true if the user-agent is running on a mobile device */
  readonly mobile: boolean;

  /** Returns the platform brand the user-agent is running on */
  readonly platform: string;

  /** Returns a Promise that resolves with high entropy values */
  getHighEntropyValues(hints: string[]): Promise<UAHighEntropyValues>;

  /** Returns a JSON representation of the low entropy properties */
  toJSON(): { brands: UADataValues[]; mobile: boolean; platform: string };
}

/**
 * Navigator interface following the HTML specification
 * https://html.spec.whatwg.org/multipage/system-state.html#the-navigator-object
 */
interface Navigator {
  /** Returns the complete User-Agent header */
  readonly userAgent: string;

  /** Returns the string "Mozilla" for compatibility */
  readonly appCodeName: string;

  /** Returns the string "Netscape" for compatibility */
  readonly appName: string;

  /** Returns the version of the browser */
  readonly appVersion: string;

  /** Returns the name of the platform */
  readonly platform: string;

  /** Returns the string "Gecko" for compatibility */
  readonly product: string;

  /** Returns the product sub-version */
  readonly productSub: string;

  /** Returns the vendor string */
  readonly vendor: string;

  /** Returns the vendor sub-version */
  readonly vendorSub: string;

  /** Returns a NavigatorUAData object for User-Agent Client Hints */
  readonly userAgentData: NavigatorUAData;
}

/**
 * Global clientInformation instance (alias for navigator)
 */
declare const clientInformation: Navigator;
