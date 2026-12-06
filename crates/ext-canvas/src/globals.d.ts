// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * An offscreen Canvas implementation.
 */
type CanvasFillRule = "nonzero" | "evenodd";
type CanvasLineCap = "butt" | "round" | "square";
type CanvasLineJoin = "miter" | "round" | "bevel";
type CanvasTextAlign = "start" | "end" | "left" | "right" | "center";
type CanvasTextBaseline =
  | "top"
  | "hanging"
  | "middle"
  | "alphabetic"
  | "ideographic"
  | "bottom";
type CanvasDirection = "ltr" | "rtl" | "inherit";
type CanvasFontKerning = "auto" | "normal" | "none";
type CanvasFontStretch =
  | "ultra-condensed"
  | "extra-condensed"
  | "condensed"
  | "semi-condensed"
  | "normal"
  | "semi-expanded"
  | "expanded"
  | "extra-expanded"
  | "ultra-expanded";
type CanvasFontVariantCaps =
  | "normal"
  | "small-caps"
  | "all-small-caps"
  | "petite-caps"
  | "all-petite-caps"
  | "unicase"
  | "titling-caps";
type CanvasTextRendering =
  | "auto"
  | "optimizeSpeed"
  | "optimizeLegibility"
  | "geometricPrecision";
type ImageSmoothingQuality = "low" | "medium" | "high";
type CanvasPatternRepetition =
  | "repeat"
  | "repeat-x"
  | "repeat-y"
  | "no-repeat";

declare class OffscreenCanvas {
  /**
   * Create a new off-screen canvas with the given dimensions.
   */
  constructor(width: number, height: number);
  /** Internal resource id. Used by `Window.presentCanvas`. */
  readonly rid: number;
  /** Get the width of the canvas. */
  getWidth(): number;
  /** Get the height of the canvas. */
  getHeight(): number;
  /**
   * Returns a 2D rendering context or null if not available.
   */
  getContext(type: "2d"): CanvasRenderingContext2D | null;
  /**
   * Renders the canvas to finalize GPU operations and optionally extract pixel data.
   * Returns true if rendering was successful, false otherwise.
   */
  render(): boolean;
  /**
   * Saves the canvas as a PNG image file.
   * Returns true if save was successful, false otherwise.
   */
  saveAsPng(path: string): boolean;
  /** Encode the canvas to image bytes. Supports "image/png" (default) and "image/jpeg". */
  toBuffer(type?: "image/png" | "image/jpeg", quality?: number): Uint8Array;
  /** Image encoding for embedding canvas output in a data URL. */
  toDataURL(type?: string, quality?: number): string;
  /** Encode the canvas as a Blob. */
  convertToBlob(
    options?: { type?: string; quality?: number },
  ): Promise<Blob>;
}

/**
 * The 2D rendering context for a Canvas.
 */
declare class CanvasRenderingContext2D {
  /**
   * Gets or sets the current fill style for drawing operations.
   * Accepts a CSS color string, a `CanvasGradient`, or a `CanvasPattern`.
   */
  fillStyle: string | CanvasGradient | CanvasPattern;
  /**
   * Gets or sets the current stroke style for drawing operations.
   * Accepts a CSS color string, a `CanvasGradient`, or a `CanvasPattern`.
   */
  strokeStyle: string | CanvasGradient | CanvasPattern;
  /** Gets or sets the line width for drawing operations. Default 1. */
  lineWidth: number;
  /** Gets or sets the line cap style. Default "butt". */
  lineCap: CanvasLineCap;
  /** Gets or sets the line join style. Default "miter". */
  lineJoin: CanvasLineJoin;
  /** Gets or sets the miter limit. Default 10. */
  miterLimit: number;
  /** Gets or sets the line dash offset. Default 0. */
  lineDashOffset: number;
  /** Gets or sets image smoothing. Default true. */
  imageSmoothingEnabled: boolean;
  /** Gets or sets image smoothing quality. Default "low". */
  imageSmoothingQuality: ImageSmoothingQuality;
  /** Gets or sets a CSS filter string. Default "none" (stored but not applied). */
  filter: string;
  /**
   * Gets or sets the global alpha value (transparency) for drawing
   * operations. Values range from 0.0 (transparent) to 1.0 (opaque).
   */
  globalAlpha: number;
  /**
   * Compositing mode for subsequent drawing operations.
   */
  globalCompositeOperation: string;

  // Shadow properties
  /** Gets or sets the blur radius used for shadows. Default 0. */
  shadowBlur: number;
  /** Gets or sets the shadow color. Default `rgba(0, 0, 0, 0)`. */
  shadowColor: string;
  /** Gets or sets the horizontal shadow offset. Default 0. */
  shadowOffsetX: number;
  /** Gets or sets the vertical shadow offset. Default 0. */
  shadowOffsetY: number;

  // Text properties
  /** Gets or sets the current font, e.g. `"18px sans-serif"`. Default `"10px sans-serif"`. */
  font: string;
  /** Gets or sets text alignment. Default `"start"`. */
  textAlign: CanvasTextAlign;
  /** Gets or sets the text baseline. Default `"alphabetic"`. */
  textBaseline: CanvasTextBaseline;
  /** Gets or sets the text direction. Default `"inherit"`. */
  direction: CanvasDirection;
  /** Letter spacing as a CSS `<length>` (e.g. `"2px"`, `"0.5em"`). Default `"0px"`. */
  letterSpacing: string;
  /** Word spacing as a CSS `<length>`. Default `"0px"`. */
  wordSpacing: string;
  /** Font kerning. Default `"auto"`. */
  fontKerning: CanvasFontKerning;
  /** Font stretch (one of the nine CSS keywords). Default `"normal"`. */
  fontStretch: CanvasFontStretch;
  /** Font variant caps. Default `"normal"`. */
  fontVariantCaps: CanvasFontVariantCaps;
  /** Text rendering hint. Default `"auto"`. */
  textRendering: CanvasTextRendering;
  /** BCP 47 language tag, or `"inherit"`. Default `"inherit"`. */
  lang: string;

  /** Resets the context to its default state per HTML spec. */
  reset(): void;
  /** Web-compatible context-loss query. */
  isContextLost(): boolean;
  /** Sets the line dash pattern. */
  setLineDash(segments: number[]): void;
  /** Returns the current line dash pattern. */
  getLineDash(): number[];

  // Path construction
  /** Creates an arc on the current path. */
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  /** Adds an arc-to segment to the current path. */
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  /** Begins a new path. */
  beginPath(): void;
  /** Adds a cubic Bézier curve to the current path. */
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  /** Closes the current path. */
  closePath(): void;
  /** Moves the path starting point. */
  moveTo(x: number, y: number): void;
  /** Adds a straight line from the last point to (x, y). */
  lineTo(x: number, y: number): void;
  /** Adds a rectangle sub-path. */
  rect(x: number, y: number, width: number, height: number): void;
  /** Adds a quadratic Bézier curve to the current path. */
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  /** Adds an ellipse sub-path. */
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  /** Adds a rounded rectangle sub-path. */
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii?:
      | number
      | { x: number; y: number }
      | Array<number | { x: number; y: number }>,
  ): void;

  // Rectangles
  /** Clears the specified rectangular area. */
  clearRect(x: number, y: number, width: number, height: number): void;
  /** Draws a filled rectangle with the current fill style. */
  fillRect(x: number, y: number, width: number, height: number): void;
  /** Draws a stroked rectangle with the current stroke style. */
  strokeRect(x: number, y: number, width: number, height: number): void;

  // Fill / stroke / clip
  /** Fills the current path (or given `Path2D`) with the current fill style. */
  fill(fillRule?: CanvasFillRule): void;
  fill(path: Path2D, fillRule?: CanvasFillRule): void;
  /** Strokes the current path (or given `Path2D`) with the current stroke style. */
  stroke(path?: Path2D): void;
  /** Turns the current path (or given `Path2D`) into the clipping region. */
  clip(fillRule?: CanvasFillRule): void;
  clip(path: Path2D, fillRule?: CanvasFillRule): void;

  // Hit testing
  /** Returns whether the given point is inside the current path. */
  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInPath(
    path: Path2D,
    x: number,
    y: number,
    fillRule?: CanvasFillRule,
  ): boolean;
  /** Returns whether the given point is inside the stroked path. */
  isPointInStroke(x: number, y: number): boolean;
  isPointInStroke(path: Path2D, x: number, y: number): boolean;

  // Gradients & patterns
  /** Creates a linear gradient along the line between two points. */
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): CanvasGradient;
  /** Creates a radial gradient between two circles. */
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): CanvasGradient;
  /** Creates a conic gradient around a point. */
  createConicGradient(
    startAngle: number,
    x: number,
    y: number,
  ): CanvasGradient;
  /** Creates a pattern from an image with the given repetition mode. */
  createPattern(
    image: ImageBitmap,
    repetition: CanvasPatternRepetition,
  ): CanvasPattern | null;

  // State
  /** Saves the current canvas state to a stack. */
  save(): void;
  /** Restores the most recently saved canvas state from the stack. */
  restore(): void;

  // Transforms
  /** Adds a rotation (in radians) to the current transform. */
  rotate(angle: number): void;
  /** Adds a scaling transformation. */
  scale(x: number, y: number): void;
  /** Adds a translation. */
  translate(x: number, y: number): void;
  /** Multiplies the current transform by the given 2×3 matrix. */
  transform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;
  /** Resets the current transform, then applies the given matrix. */
  setTransform(
    a: number,
    b: number,
    c: number,
    d: number,
    e: number,
    f: number,
  ): void;
  setTransform(matrix?: DOMMatrix2DInit | DOMMatrixReadOnly | null): void;
  /** Resets the current transform to identity. */
  resetTransform(): void;
  /** Returns the current transformation matrix. */
  getTransform(): DOMMatrix;

  // Text
  /** Returns a `TextMetrics` object for the given text in the current font. */
  measureText(text: string): TextMetrics;
  /** Draws filled text at (x, y). */
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  /** Draws stroked (outlined) text at (x, y). */
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;

  // Image drawing
  /** Draws an image at (dx, dy). */
  drawImage(image: ImageBitmap, dx: number, dy: number): void;
  /** Draws an image at (dx, dy) scaled to (dWidth, dHeight). */
  drawImage(
    image: ImageBitmap,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
  ): void;
  /** Draws a sub-rect of an image at (dx, dy) scaled to (dWidth, dHeight). */
  drawImage(
    image: ImageBitmap,
    sx: number,
    sy: number,
    sWidth: number,
    sHeight: number,
    dx: number,
    dy: number,
    dWidth: number,
    dHeight: number,
  ): void;

  // ImageData
  /** Creates a new blank `ImageData` with the given dimensions. */
  createImageData(width: number, height: number): ImageData;
  /** Creates a new `ImageData` matching the dimensions of another. */
  createImageData(imageData: ImageData): ImageData;
  /** Returns pixel data for the given rectangle. */
  getImageData(sx: number, sy: number, sw: number, sh: number): ImageData;
  /** Paints pixel data at (dx, dy). */
  putImageData(imageData: ImageData, dx: number, dy: number): void;
  /** Paints a dirty sub-rect of pixel data at (dx, dy). */
  putImageData(
    imageData: ImageData,
    dx: number,
    dy: number,
    dirtyX: number,
    dirtyY: number,
    dirtyWidth: number,
    dirtyHeight: number,
  ): void;
}

/**
 * A reusable path description. Can be constructed from another `Path2D`,
 * an SVG path string (`"M10 10 L20 20"`), or empty.
 */
declare class Path2D {
  constructor(path?: Path2D | string);
  addPath(path: Path2D, transform?: DOMMatrix2DInit | DOMMatrixReadOnly): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(
    x: number,
    y: number,
    w: number,
    h: number,
    radii?:
      | number
      | { x: number; y: number }
      | Array<number | { x: number; y: number }>,
  ): void;
  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInStroke(x: number, y: number, lineWidth?: number): boolean;
}

declare class CanvasGradient {
  /** Adds a new color stop. `offset` must be in [0, 1]. */
  addColorStop(offset: number, color: string): void;
}

/**
 * A pattern created from an `ImageBitmap` with a given repetition mode.
 */
declare class CanvasPattern {
  /** Sets the transformation matrix applied when rendering this pattern. */
  setTransform(transform?: DOMMatrix2DInit | DOMMatrixReadOnly | null): void;
}

/**
 * Dimensions of measured text returned by `measureText`.
 */
declare class TextMetrics {
  /** Pen advance width of the text. */
  readonly width: number;
  readonly actualBoundingBoxLeft: number;
  readonly actualBoundingBoxRight: number;
  /** Font ascent (em-ascent) above the alphabetic baseline, positive. */
  readonly fontBoundingBoxAscent: number;
  /** Font descent (em-descent) below the alphabetic baseline, positive. */
  readonly fontBoundingBoxDescent: number;
  readonly actualBoundingBoxAscent: number;
  readonly actualBoundingBoxDescent: number;
  readonly emHeightAscent: number;
  readonly emHeightDescent: number;
  /** Hanging baseline offset above alphabetic baseline. */
  readonly hangingBaseline: number;
  /** Alphabetic baseline offset (always 0). */
  readonly alphabeticBaseline: number;
  /** Ideographic baseline offset below alphabetic baseline (negative). */
  readonly ideographicBaseline: number;
}

/**
 * A bitmap image resource.
 */
// @ts-ignore ImageBitmap is available in Deno's scope
declare class ImageBitmap {
  /** The width of the image in pixels. */
  readonly width: number;
  /** The height of the image in pixels. */
  readonly height: number;
}

/**
 * ImageData represents the underlying pixel data of a canvas area.
 */
declare class ImageData {
  /** Creates a new blank `ImageData` with the given dimensions. */
  constructor(width: number, height: number);
  /** Creates an `ImageData` wrapping an existing `Uint8ClampedArray`. */
  constructor(data: Uint8ClampedArray, width: number, height?: number);

  /** The width of the ImageData in pixels. */
  readonly width: number;
  /** The height of the ImageData in pixels. */
  readonly height: number;
  /** The one-dimensional array containing the pixel data in RGBA order. */
  readonly data: Uint8ClampedArray;
}

interface DOMMatrix2DInit {
  a?: number;
  b?: number;
  c?: number;
  d?: number;
  e?: number;
  f?: number;
  m11?: number;
  m12?: number;
  m21?: number;
  m22?: number;
  m41?: number;
  m42?: number;
}

declare class DOMMatrixReadOnly {
  constructor(init?: number[] | DOMMatrix2DInit | string);
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
  readonly m11: number;
  readonly m12: number;
  readonly m21: number;
  readonly m22: number;
  readonly m41: number;
  readonly m42: number;
  readonly is2D: boolean;
  readonly isIdentity: boolean;
  multiply(other: DOMMatrix2DInit | DOMMatrixReadOnly): DOMMatrix;
  translate(tx: number, ty?: number): DOMMatrix;
  scale(sx: number, sy?: number): DOMMatrix;
  rotate(angleDegrees: number): DOMMatrix;
  inverse(): DOMMatrix;
  transformPoint(point: { x: number; y: number }): { x: number; y: number };
  toFloat32Array(): Float32Array;
  toString(): string;
}

declare class DOMMatrix extends DOMMatrixReadOnly {
  constructor(init?: number[] | DOMMatrix2DInit | string);
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  multiplySelf(other: DOMMatrix2DInit | DOMMatrixReadOnly): DOMMatrix;
  translateSelf(tx: number, ty?: number): DOMMatrix;
  scaleSelf(sx: number, sy?: number): DOMMatrix;
  rotateSelf(angleDegrees: number): DOMMatrix;
  invertSelf(): DOMMatrix;
}

/**
 * Creates an ImageBitmap from a file path or URL.
 * @param path The file path or URL to load.
 */
declare function createImageBitmap(path: string): ImageBitmap;
