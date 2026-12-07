import { dlopen } from "andromeda:ffi";
import { env } from "andromeda:process";

const encoder = new TextEncoder();
const cstr = (text: string): Uint8Array => encoder.encode(`${text}\0`);

// Raylib's Color is a 4-byte { r, g, b, a } struct passed as a packed little-endian u32.
const rgba = (r: number, g: number, b: number, a = 255): number =>
  (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;

function resolveRaylibPath(): string {
  const fromEnv = env.get("RAYLIB_PATH");
  if (fromEnv) return fromEnv;
  return "/opt/homebrew/lib/libraylib.dylib";
}

const raylibPath = resolveRaylibPath();
const rl = dlopen(raylibPath, {
  InitWindow: { parameters: ["i32", "i32", "buffer"], result: "void" },
  CloseWindow: { parameters: [], result: "void" },
  WindowShouldClose: { parameters: [], result: "bool" },
  SetTargetFPS: { parameters: ["i32"], result: "void" },
  GetFrameTime: { parameters: [], result: "f32" },
  BeginDrawing: { parameters: [], result: "void" },
  EndDrawing: { parameters: [], result: "void" },
  ClearBackground: { parameters: ["u32"], result: "void" },
  DrawText: { parameters: ["buffer", "i32", "i32", "i32", "u32"], result: "void" },
  DrawCircle: { parameters: ["i32", "i32", "f32", "u32"], result: "void" },
  DrawRectangle: { parameters: ["i32", "i32", "i32", "i32", "u32"], result: "void" },
  DrawFPS: { parameters: ["i32", "i32"], result: "void" },
  IsKeyDown: { parameters: ["i32"], result: "bool" },
});

const {
  InitWindow,
  CloseWindow,
  WindowShouldClose,
  SetTargetFPS,
  GetFrameTime,
  BeginDrawing,
  EndDrawing,
  ClearBackground,
  DrawText,
  DrawCircle,
  DrawRectangle,
  DrawFPS,
  IsKeyDown,
} = rl.symbols;

const WIDTH = 800;
const HEIGHT = 500;
const KEY_RIGHT = 262;
const KEY_LEFT = 263;
const KEY_DOWN = 264;
const KEY_UP = 265;

const BG = rgba(12, 14, 22);
const PANEL = rgba(22, 26, 40);
const ACCENT = rgba(99, 102, 241);
const GLOW = rgba(99, 102, 241, 70);
const TEXT = rgba(236, 240, 248);
const MUTED = rgba(148, 163, 184);

const titleBuf = cstr("Andromeda + Raylib FFI");
const headingBuf = cstr("Andromeda Pure-Rust FFI + Raylib");
const hintBuf = cstr("Use Arrow keys to nudge the orb. Press ESC to quit.");

let x = WIDTH / 2;
let y = HEIGHT / 2;
let vx = 260;
let vy = 190;
const radius = 26;

InitWindow(WIDTH, HEIGHT, titleBuf);
SetTargetFPS(60);

try {
  while (!WindowShouldClose()) {
    const dt = (GetFrameTime() as number) || 1 / 60;

    if (IsKeyDown(KEY_RIGHT)) vx += 400 * dt;
    if (IsKeyDown(KEY_LEFT)) vx -= 400 * dt;
    if (IsKeyDown(KEY_DOWN)) vy += 400 * dt;
    if (IsKeyDown(KEY_UP)) vy -= 400 * dt;

    x += vx * dt;
    y += vy * dt;

    if (x - radius < 20) {
      x = 20 + radius;
      vx = Math.abs(vx);
    } else if (x + radius > WIDTH - 20) {
      x = WIDTH - 20 - radius;
      vx = -Math.abs(vx);
    }

    if (y - radius < 90) {
      y = 90 + radius;
      vy = Math.abs(vy);
    } else if (y + radius > HEIGHT - 20) {
      y = HEIGHT - 20 - radius;
      vy = -Math.abs(vy);
    }

    BeginDrawing();
    ClearBackground(BG);
    DrawRectangle(20, 90, WIDTH - 40, HEIGHT - 110, PANEL);
    DrawCircle(Math.round(x), Math.round(y), radius + 12, GLOW);
    DrawCircle(Math.round(x), Math.round(y), radius, ACCENT);
    DrawText(headingBuf, 20, 20, 26, TEXT);
    DrawText(hintBuf, 20, 54, 16, MUTED);
    DrawFPS(WIDTH - 95, 22);
    EndDrawing();
  }
} finally {
  CloseWindow();
  rl.close();
}
