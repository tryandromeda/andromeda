// Server-side binary-safe round-trip. Networked: run the fixture server first,
// then run this against it:
//
//   FIXTURE_PORT=8799 andromeda run tests/js/fetch/fixture_server.ts   # terminal 1
//   FIXTURE_PORT=8799 andromeda run tests/js/fetch/server_binary_echo.test.ts  # terminal 2
//
// A non-UTF-8 body POSTed to /echo-body must come back byte for byte.
import { env } from "andromeda:process";

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`server_binary_echo.test: ${msg}`);
}

const PORT = env.get("FIXTURE_PORT") ?? "8799";

// Every byte value 0x00..0xFF.
const payload = new Uint8Array(256);
for (let i = 0; i < payload.length; i++) {
  payload[i] = i;
}

const res = await fetch(`http://127.0.0.1:${PORT}/echo-body`, {
  method: "POST",
  body: payload,
});

assert(res.status === 200, `expected 200, got ${res.status}`);

const echoed = new Uint8Array(await res.arrayBuffer());

assert(
  echoed.length === payload.length,
  `length mismatch: sent ${payload.length}, got ${echoed.length}`,
);
for (let i = 0; i < payload.length; i++) {
  assert(
    echoed[i] === payload[i],
    `byte ${i} mismatch: sent 0x${payload[i].toString(16)}, got 0x${
      echoed[i].toString(16)
    }`,
  );
}

// A CSS-sized response stays byte-exact.
const largeRes = await fetch(`http://127.0.0.1:${PORT}/large-response`);
assert(largeRes.status === 200, `large response status: ${largeRes.status}`);
const large = new Uint8Array(await largeRes.arrayBuffer());
assert(large.length === 16 * 1024, `large response length: ${large.length}`);
for (const i of [0, 1, 4095, 4096, 8192, large.length - 1]) {
  assert(
    large[i] === ((i * 131 + 7) & 0xff),
    `large response byte ${i} mismatch`,
  );
}

console.log("server_binary_echo.test: all checks passed");
