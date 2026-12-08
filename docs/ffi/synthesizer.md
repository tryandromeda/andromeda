# Terminal synthesizer

The example generates mono 16-bit PCM in TypeScript, sends it to SDL3 through
`andromeda:ffi`, and draws a small waveform and note display in your terminal.
It opens no window. Interactive raw keyboard input currently requires macOS or
Linux because Andromeda's TTY raw-mode implementation is Unix-only. The headless
audio check can run wherever SDL3 and Andromeda are available.

## Install and run

The example needs SDL3 version 3.2 or newer. On macOS with Homebrew, run
`brew install sdl3`. On Linux, install your distribution's SDL3 shared-library
package. For the headless check on Windows, obtain `SDL3.dll` from the
[official SDL releases](https://github.com/libsdl-org/SDL/releases) and put it
beside the executable or on the DLL search path.

From the repository root, run this in an interactive terminal.

```sh
andromeda run examples/ffi_synth.ts
```

The loader tries common SDL3 library names and macOS installation paths. Set
`SDL3_PATH` to an explicit shared library when needed.

```sh
SDL3_PATH=/path/to/libSDL3.so.0 andromeda run examples/ffi_synth.ts
```

Use `./target/debug/andromeda` in place of `andromeda` to run a local build.

## Controls

- Play the chromatic octave with **A W S E D F T G Y H U J K**.
- Choose sine, square, or saw waves with **1**, **2**, or **3**.
- Change octave with **Z** and **X**.
- Release every note with **Space**.
- Quit with **Q**, **Ctrl-C**, or **Ctrl-D**.

Ordinary terminals report keypresses without key-release events. Each press
therefore opens a 220 ms note gate, followed by a short release envelope.
Repeated keypresses extend the gate, so normal keyboard repeat can sustain a
note after its initial repeat delay. Several different keys pressed close
together form a chord. Up to four voices play together; a fifth key replaces the
oldest note. Releasing a physical key does not directly stop its note. No
extended terminal keyboard protocol is required. Arrow-key and function-key
escape sequences are ignored.

The terminal uses its alternate screen and hides the cursor while running. The
example restores the cursor, normal screen, and cooked input when it exits,
including its error paths. It requires terminal input and output and refuses
redirected streams before opening the audio device. Terminal output uses ASCII
and adapts to the current terminal size.

## Headless verification

```sh
andromeda run examples/ffi_synth.ts --check
```

This mode selects SDL's dummy audio driver and needs no interactive terminal. It
generates a C-major chord for each waveform, checks that samples are finite and
bounded, verifies release decay and retriggered gates, checks terminal controls,
four-voice limiting, and narrow layouts, and verifies that SDL consumes the
queued PCM. Successful execution prints `Synthesizer audio checks passed`. It
also reports wall-clock synthesis time relative to audio duration for sustained
three-, four-, and eight-voice synthesis. Eight voices are a benchmark stress
case; interactive playback is limited to four. Timing is reported rather than
enforced as a machine-dependent test threshold. It does not verify a physical
audio device or audible sound.

## FFI details

[`SDL_OpenAudioDeviceStream`](https://wiki.libsdl.org/SDL3/SDL_OpenAudioDeviceStream)
receives an `SDL_AudioSpec` buffer containing the native-endian audio format,
channel count, and sample rate. No C structure is passed by value. The format is
mono signed 16-bit PCM at 24 kHz. A 2048-sample wavetable, integer phase
accumulators, and fixed-point envelopes keep the sample loop inexpensive. Four
voices have enough headroom to mix without a per-sample limiter.

The stream uses a null audio callback. A short asynchronous loop keeps roughly
43 ms of PCM queued through
[`SDL_PutAudioStreamData`](https://wiki.libsdl.org/SDL3/SDL_PutAudioStreamData),
which copies the supplied samples. The refill loop generates at most four blocks
before yielding, so overload cannot trap it in an endless refill. Terminal input
is read asynchronously so it does not block audio generation. This keeps
JavaScript and the VM off the device's real-time audio thread. Long VM pauses
can still cause underruns.

The stream is destroyed before SDL shuts down and the dynamic library closes.
The example shows buffer arguments, native pointers, C strings, native structure
layout, errors, and explicit resource lifetimes. `UnsafeCallback` is
demonstrated separately by the callback regressions rather than being placed on
the real-time audio path.
