import { dlopen, type PointerObject, UnsafePointerView } from "andromeda:ffi";
import { args, env, exit } from "andromeda:process";
import { sleep } from "andromeda:time";
import { consoleSize, stdin, stdout } from "andromeda:tty";

const check = args.includes("--check");
if (check) env.set("SDL_AUDIO_DRIVER", "dummy");
if (!check && (!stdin.isTerminal() || !stdout.isTerminal())) {
  throw new Error(
    "The synthesizer needs an interactive terminal. Use --check for headless audio verification.",
  );
}

const definitions = {
  SDL_Init: { parameters: ["u32"], result: "bool" },
  SDL_Quit: { parameters: [], result: "void" },
  SDL_GetError: { parameters: [], result: "pointer" },
  SDL_OpenAudioDeviceStream: {
    parameters: ["u32", "buffer", "pointer", "pointer"],
    result: "pointer",
  },
  SDL_ResumeAudioStreamDevice: { parameters: ["pointer"], result: "bool" },
  SDL_GetAudioStreamQueued: { parameters: ["pointer"], result: "i32" },
  SDL_FlushAudioStream: { parameters: ["pointer"], result: "bool" },
  SDL_PutAudioStreamData: {
    parameters: ["pointer", "buffer", "i32"],
    result: "bool",
  },
  SDL_DestroyAudioStream: { parameters: ["pointer"], result: "void" },
} as const;

function openSDL() {
  const override = env.get("SDL3_PATH");
  const candidates = override ? [override] : [
    "libSDL3.so.0",
    "libSDL3.so",
    "SDL3.dll",
    "libSDL3.dylib",
    "/opt/homebrew/lib/libSDL3.dylib",
    "/usr/local/lib/libSDL3.dylib",
    "/Library/Frameworks/SDL3.framework/SDL3",
  ];
  for (const path of candidates) {
    try {
      return dlopen(path, definitions);
    } catch { /* Try the next platform library. */ }
  }
  throw new Error(
    `Could not load SDL3. Install SDL3 or set SDL3_PATH to its shared library. See docs/ffi/synthesizer.md${
      override ? ` (${override})` : ""
    }`,
  );
}

const library = openSDL();
const sdl = library.symbols;
function requireSDL(success: unknown, operation: string) {
  if (success) return;
  const pointer = sdl.SDL_GetError() as PointerObject | null;
  throw new Error(
    `${operation} failed. ${
      pointer
        ? new UnsafePointerView(pointer).getCString()
        : "Unknown SDL error"
    }`,
  );
}

const RATE = 24_000;
const BLOCK = 256;
const TARGET_BYTES = BLOCK * 2 * 4;
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
// SDL_AudioSpec has an enum and two C ints, each occupying four bytes.
const spec = new Uint8Array(12);
const specView = new DataView(spec.buffer);
specView.setUint32(0, littleEndian ? 0x8010 : 0x9010, littleEndian);
specView.setInt32(4, 1, littleEndian);
specView.setInt32(8, RATE, littleEndian);

type Waveform = "sine" | "square" | "saw";
type Voice = {
  note: number;
  step: number;
  phase: number;
  gain: number;
  released: boolean;
  until: number;
};
const waveforms: Waveform[] = ["sine", "square", "saw"];
let waveform: Waveform = "sine";
let octave = 4;
const voices = new Map<string, Voice>();
const samples = new Int16Array(BLOCK);
const trace = new Int16Array(BLOCK);
const TABLE_SIZE = 2048;
const GAIN = 65536;
const attack = Math.ceil(GAIN / (0.006 * RATE));
const tables = {
  sine: new Int16Array(TABLE_SIZE),
  square: new Int16Array(TABLE_SIZE),
  saw: new Int16Array(TABLE_SIZE),
};
for (let i = 0; i < TABLE_SIZE; i++) {
  tables.sine[i] = Math.round(Math.sin(i / TABLE_SIZE * Math.PI * 2) * 4095);
  tables.square[i] = i < TABLE_SIZE / 2 ? 4095 : -4095;
  tables.saw[i] = Math.round((i / TABLE_SIZE * 2 - 1) * 4095);
}
const release = Math.ceil(GAIN / (0.08 * RATE));
const GATE = Math.round(RATE * 0.22);
const noteKeys = "awsedftgyhujk";
const noteNames = [
  "C",
  "C#",
  "D",
  "D#",
  "E",
  "F",
  "F#",
  "G",
  "G#",
  "A",
  "A#",
  "B",
];
let generatedFrames = 0;

const MAX_VOICES = 4;
function makeVoice(note: number, previous?: Voice): Voice {
  return {
    note,
    step: Math.round(440 * 2 ** ((note - 69) / 12) / RATE * 0x1000000),
    phase: previous?.phase ?? 0,
    gain: previous?.gain ?? 0,
    released: false,
    until: generatedFrames + GATE,
  };
}
function press(id: string, semitone: number) {
  let previous = voices.get(id);
  if (!previous && voices.size >= MAX_VOICES) {
    const oldest = voices.keys().next().value!;
    previous = voices.get(oldest);
    voices.delete(oldest);
  }
  voices.set(id, makeVoice((octave + 1) * 12 + semitone, previous));
}

function releaseVoice(id: string) {
  const voice = voices.get(id);
  if (voice) voice.released = true;
}
function releaseAll() {
  for (const voice of voices.values()) voice.released = true;
}
function renderAudio() {
  const output = samples;
  const size = BLOCK;
  const ceiling = GAIN;
  const attackStep = attack;
  const releaseStep = release;
  const frame = generatedFrames;
  output.fill(0);
  const table = tables[waveform];
  for (const [id, voice] of voices) {
    let phase = voice.phase;
    let gain = voice.gain;
    const step = voice.step;
    const releaseAt = voice.released ? 0 : voice.until - frame;
    for (let i = 0; i < size; i++) {
      if (i >= releaseAt) {
        gain -= releaseStep;
        if (gain <= 0) {
          gain = 0;
          break;
        }
      } else if (gain < ceiling) {
        gain += attackStep;
        if (gain > ceiling) gain = ceiling;
      }
      output[i] += table[phase >>> 13] * gain >> 16;
      phase = (phase + step) & 0xffffff;
    }
    voice.phase = phase;
    voice.gain = gain;
    voice.released = releaseAt < size;
    if (voice.released && gain === 0) voices.delete(id);
  }
  generatedFrames += size;
  trace.set(output);
  return output;
}

function benchmarkVoices(count: number) {
  voices.clear();
  for (let i = 0; i < count; i++) {
    const id = `benchmark-${i}`;
    const voice = makeVoice((octave + 1) * 12 + i);
    voice.until = Infinity;
    voices.set(id, voice);
  }
  renderAudio();
  const blocks = Math.ceil(RATE * 0.5 / BLOCK);
  const start = Date.now();
  for (let i = 0; i < blocks; i++) renderAudio();
  const elapsed = Date.now() - start;
  const duration = blocks * BLOCK / RATE * 1000;
  voices.clear();
  console.log(
    `Synth performance ${count} voices ${elapsed.toFixed(1)} ms for ${
      duration.toFixed(1)
    } ms PCM (${(elapsed / duration * 100).toFixed(0)}% audio budget)`,
  );
}

let running = true;
let escapeState: "none" | "escape" | "sequence" = "none";
function handleInput(input: string) {
  for (const character of input.toLowerCase()) {
    if (character === "\x1b") {
      escapeState = "escape";
      continue;
    }
    if (escapeState === "escape") {
      escapeState = character === "[" || character === "o"
        ? "sequence"
        : "none";
      continue;
    }
    if (escapeState === "sequence") {
      if (character >= "@" && character <= "~") escapeState = "none";
      continue;
    }
    if (character === "q" || character === "\x03" || character === "\x04") {
      running = false;
      return;
    }
    if (character === " ") releaseAll();
    if (character === "z" || character === "x") {
      octave = Math.max(1, Math.min(7, octave + (character === "z" ? -1 : 1)));
      releaseAll();
    }
    const shape = waveforms[Number(character) - 1];
    if (shape) waveform = shape;
    const note = noteKeys.indexOf(character);
    if (note >= 0) press(character, note);
  }
}

function terminalFrame(columns: number, rows: number): string {
  const width = Math.max(1, Math.min(110, columns - 1));
  const height = Math.max(1, rows - 1);
  const waveHeight = Math.max(1, Math.min(9, rows - 11));
  const center = Math.floor(waveHeight / 2);
  const grid = Array.from(
    { length: waveHeight },
    (_, row) => Array(width).fill(row === center ? "-" : " "),
  );
  const peak = trace.reduce(
    (peak, value) => Math.max(peak, Math.abs(value)),
    3000,
  );
  for (let x = 0; x < width; x++) {
    const sample =
      trace[Math.floor(x / Math.max(1, width - 1) * (trace.length - 1))];
    const row = Math.max(
      0,
      Math.min(waveHeight - 1, center - Math.round(sample / peak * center)),
    );
    grid[row][x] = "*";
  }
  const notes = [...voices.values()].filter((voice) => !voice.released)
    .map((voice) =>
      `${noteNames[voice.note % 12]}${Math.floor(voice.note / 12) - 1}`
    );
  return [
    "ANDROMEDA SYNTH",
    "Q / Ctrl-C quit",
    "",
    `Wave ${waveform.toUpperCase()}   Octave ${octave}   Notes ${
      notes.join(" ") || "-"
    }`,
    "",
    ...grid.map((row) => row.join("")),
    "",
    "A W S E D F T G Y H U J K   C C# D D# E F F# G G# A A# B C",
    "1 sine   2 square   3 saw   Z/X octave   Space release all",
    "4 voices. Each press plays 220 ms; repeated keys extend the note.",
  ].slice(0, height).map((line) => "\x1b[2K" + line.slice(0, width)).join(
    "\r\n",
  );
}

let stream: PointerObject | null = null;
let initialized = false;
let failure: unknown;
try {
  requireSDL(sdl.SDL_Init(0x10), "SDL_Init");
  initialized = true;
  stream = sdl.SDL_OpenAudioDeviceStream(0xffffffff, spec, null, null) as
    | PointerObject
    | null;
  requireSDL(stream !== null, "SDL_OpenAudioDeviceStream");

  function queuedBytes() {
    const count = sdl.SDL_GetAudioStreamQueued(stream) as number;
    requireSDL(count >= 0, "SDL_GetAudioStreamQueued");
    return count;
  }
  function queueBlock() {
    const block = renderAudio();
    requireSDL(
      sdl.SDL_PutAudioStreamData(stream, block, block.byteLength),
      "SDL_PutAudioStreamData",
    );
  }
  function refill() {
    for (let blocks = 0; blocks < 4 && queuedBytes() < TARGET_BYTES; blocks++) {
      queueBlock();
    }
  }

  if (check) {
    let energy = 0;
    for (const shape of waveforms) {
      waveform = shape;
      press("check-C", 0);
      press("check-E", 4);
      press("check-G", 7);
      queueBlock();
      for (const value of samples) {
        if (!Number.isFinite(value) || Math.abs(value) > 32767) {
          throw new Error("Invalid PCM sample");
        }
        energy += value * value;
      }
      releaseAll();
      for (let i = 0; i < 80; i++) renderAudio();
      if (voices.size !== 0) {
        throw new Error("Released notes did not decay to silence");
      }
    }
    if (!(energy > 0) || queuedBytes() !== BLOCK * 2 * 3) {
      throw new Error("SDL did not receive the generated PCM blocks");
    }
    handleInput("\x1b");
    handleInput("[A");
    handleInput("\x1bO");
    handleInput("P");
    if (!running || voices.size !== 0) {
      throw new Error("Terminal escape sequences were treated as controls");
    }
    handleInput("2xzA");
    if (waveform !== "square" || octave !== 4 || !voices.has("a")) {
      throw new Error("Terminal controls were not applied");
    }
    renderAudio();
    const firstGate = voices.get("a")!.until;
    handleInput("a");
    if (voices.get("a")!.until <= firstGate) {
      throw new Error("Repeated keys did not extend the gate");
    }
    const frame = terminalFrame(52, 18);
    if (
      !frame.includes("SQUARE") || !frame.includes("C4") || !frame.includes("*")
    ) throw new Error("Terminal frame omitted synth state");
    for (const line of frame.split("\r\n")) {
      if (line.slice(4).length > 51) {
        throw new Error("Terminal output exceeded its width");
      }
    }
    for (const [columns, rows] of [[1, 1], [10, 5], [150, 40]]) {
      const lines = terminalFrame(columns, rows).split("\r\n");
      if (lines.length > Math.max(1, rows - 1)) {
        throw new Error("Terminal output exceeded its height");
      }
      if (
        lines.some((line) => line.slice(4).length > Math.max(1, columns - 1))
      ) throw new Error("Narrow terminal output overflowed");
    }
    handleInput(" ");
    for (let i = 0; i < 80; i++) renderAudio();
    if (voices.size !== 0) throw new Error("Space did not release every note");
    handleInput("awsed");
    if (voices.size !== 4 || voices.has("a")) {
      throw new Error("Polyphony did not replace the oldest note");
    }
    releaseAll();
    for (let i = 0; i < 80; i++) renderAudio();
    handleInput("q");
    if (running) throw new Error("Quit input was ignored");
    benchmarkVoices(3);
    benchmarkVoices(4);
    benchmarkVoices(8);
    requireSDL(sdl.SDL_FlushAudioStream(stream), "SDL_FlushAudioStream");
    requireSDL(
      sdl.SDL_ResumeAudioStreamDevice(stream),
      "SDL_ResumeAudioStreamDevice",
    );
    const deadline = Date.now() + 3000;
    while (queuedBytes() > 0 && Date.now() < deadline) await sleep(10);
    if (queuedBytes() !== 0) {
      throw new Error("Dummy audio device did not consume queued PCM");
    }
    console.log("Synthesizer audio checks passed");
  } else {
    let raw = false;
    let screen = false;
    try {
      stdin.setRaw(true);
      raw = true;
      screen = true;
      stdout.write("\x1b[?1049h\x1b[?25l\x1b[2J");
      refill();
      requireSDL(
        sdl.SDL_ResumeAudioStreamDevice(stream),
        "SDL_ResumeAudioStreamDevice",
      );
      const input = new Uint8Array(64);
      const readInput = async () => {
        while (running) {
          const count = await stdin.read(input);
          if (count === null) {
            running = false;
            break;
          }
          let text = "";
          for (let i = 0; i < count; i++) text += String.fromCharCode(input[i]);
          handleInput(text);
        }
      };
      const playAudio = async () => {
        let nextFrame = 0;
        while (running) {
          refill();
          if (Date.now() >= nextFrame) {
            const { columns, rows } = consoleSize();
            stdout.write("\x1b[H" + terminalFrame(columns, rows) + "\x1b[J");
            nextFrame = Date.now() + 50;
          }
          await sleep(8);
        }
      };
      await Promise.all([readInput(), playAudio()]);
    } finally {
      running = false;
      try {
        if (raw) stdin.setRaw(false);
      } finally {
        if (screen) stdout.write("\x1b[0m\x1b[?25h\x1b[?1049l");
      }
    }
  }
} catch (error) {
  failure = error;
} finally {
  try {
    if (stream !== null) sdl.SDL_DestroyAudioStream(stream);
  } finally {
    try {
      if (initialized) sdl.SDL_Quit();
    } finally {
      library.close();
    }
  }
}
if (failure !== undefined) {
  console.error(failure);
  exit(1);
}
