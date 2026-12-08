// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Auto-generated from Rust native module. Do not edit by hand.

declare module "andromeda:window" {
  export type WindowEventListener<D = unknown> = (event: WindowEvent<D>) => void;
  export interface WindowEvent<D = unknown> {
    type: string;
    detail: D;
    target?: Window;
  }

  /** Options for creating a native OS window. */
  export interface CreateWindowOptions {
    /** OS window title. Defaults to "Andromeda". */
    title?: string;
    /** Inner width in logical pixels. Defaults to 800. */
    width?: number;
    /** Inner height in logical pixels. Defaults to 600. */
    height?: number;
    /** Whether the user can resize the window. Defaults to true. */
    resizable?: boolean;
    /** Whether the window is visible on creation. Defaults to true. */
    visible?: boolean;
  }

  /** Window inner size and display scale factor. */
  export interface WindowSize {
    /** Inner width in physical pixels. */
    width: number;
    /** Inner height in physical pixels. */
    height: number;
    /** Display HiDPI scale factor. */
    scaleFactor: number;
  }

  /** Native window and display handle payload compatible with WebGPU surface creation. */
  export interface RawWindowHandleData {
    /** Native windowing system for this handle. */
    system: "cocoa" | "win32" | "x11" | "wayland";
    /** Pointer-sized window handle encoded as a decimal string. */
    windowHandle: string;
    /** Pointer-sized display handle encoded as a decimal string. */
    displayHandle: string;
    /** Current inner width in physical pixels. */
    width: number;
    /** Current inner height in physical pixels. */
    height: number;
  }

  /** A native OS window driven by winit and wgpu. */
  export class Window {
    /** Create and open a new native OS window. */
    constructor(options?: CreateWindowOptions);
    /** Close this native window and release its OS resources. */
    close(): void;
    /** Register an event listener for the given window event type. */
    addEventListener(eventType: string, listener: WindowEventListener): void;
    /** Remove a previously registered window event listener. */
    removeEventListener(eventType: string, listener: WindowEventListener): void;
    /** Dispatch a plain event object to registered listeners on this window. */
    dispatchEvent(event: WindowEvent): boolean;
    /** Return the native window and display handles along with current size. */
    rawHandle(): RawWindowHandleData;
    /** Update the OS window title. */
    setTitle(title: string): void;
    /** Query the window inner size and display scale factor. */
    getSize(): WindowSize;
    /** Request a new logical inner size for the window. */
    setSize(width: number, height: number): void;
    /** Show or hide the window. */
    setVisible(visible: boolean): void;
    /** Clear the window swapchain to an RGBA color and present a frame. */
    present(r: number, g: number, b: number, a?: number): void;
    /** Present the latest frame of an OffscreenCanvas into this window. */
    presentCanvas(canvas: OffscreenCanvas): void;
    /** Drive the winit event loop until all open windows are closed. */
    static mainloop(callback?: () => void | Promise<void>): Promise<void>;
    /** Whether this window has been closed. */
    readonly closed: boolean;
    /** Current inner height in pixels. */
    readonly height: number;
    /** Internal resource ID for this window. */
    readonly rid: number;
    /** Current window title. */
    readonly title: string;
    /** Current inner width in pixels. */
    readonly width: number;
  }

  /** Shorthand for creating a new Window. */
  export function createWindow(options?: CreateWindowOptions): Window;

  /** Drive the winit event loop until all open windows are closed. */
  export function mainloop(callback?: () => void | Promise<void>): Promise<void>;
}
