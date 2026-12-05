// Large-body consume across a size sweep (no network). Covers Nova GC freeing a
// suspended module's bytecode mid-await, and byte chunks decoded lossily.

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`large_body_stress.test: ${msg}`);
}

// All 256 byte values, so every size includes non-UTF-8 bytes.
function makeBytes(n: number): Uint8Array {
  const p = new Uint8Array(n);
  for (let i = 0; i < n; i++) p[i] = (i * 131 + 7) & 0xff;
  return p;
}

// Around the ~3 KB crash threshold and the 4096 read buffer. Capped at 16 KB
// since per-byte checks are slow on Nova; larger sizes are sampled below.
const SIZES = [0, 1, 100, 3500, 4095, 4096, 4097, 9000, 16384];

// 1. Binary round-trip via arrayBuffer() and bytes().
for (const n of SIZES) {
  const payload = makeBytes(n);

  const ab = new Uint8Array(await new Response(payload).arrayBuffer());
  assert(ab.length === n, `arrayBuffer size ${n}: got ${ab.length}`);
  for (let i = 0; i < n; i++) {
    assert(ab[i] === payload[i], `arrayBuffer size ${n}: byte ${i} mismatch`);
  }

  const bytes = await new Response(payload).bytes();
  assert(bytes.length === n, `bytes() size ${n}: got ${bytes.length}`);
  for (let i = 0; i < n; i++) {
    assert(bytes[i] === payload[i], `bytes() size ${n}: byte ${i} mismatch`);
  }
}

// 1b. 256 KB bodies, past the ~50 KB "Invalid handle Executable" crash. Sampled bytes only.
{
  const n = 256_000;
  const payload = makeBytes(n);
  const ab = new Uint8Array(await new Response(payload).arrayBuffer());
  assert(ab.length === n, `large arrayBuffer: got ${ab.length}`);
  for (const i of [0, 1, 4095, 4096, 50000, 128000, n - 1]) {
    assert(ab[i] === payload[i], `large arrayBuffer: byte ${i} mismatch`);
  }
}

// 2. Text round-trip via text().
for (const n of [0, 1, 1000, 5000, 16384]) {
  // Repeating multi-byte content so chunk boundaries land mid-codepoint.
  const unit = "aé🌍z";
  let s = "";
  while (s.length < n) s += unit;
  s = s.slice(0, n);
  const out = await new Response(s).text();
  assert(out === s, `text() size ${n}: content mismatch (len ${out.length})`);
}

// 3. JSON round-trip at a large size (exercises text consume + parse).
{
  const arr = [];
  for (let i = 0; i < 5000; i++) arr.push(i);
  const obj = { n: arr.length, data: arr, note: "wörld 🌍" };
  const parsed = await new Response(JSON.stringify(obj)).json();
  assert(parsed.n === 5000, "json(): n field");
  assert(parsed.data.length === 5000, "json(): data length");
  assert(parsed.data[4999] === 4999, "json(): last element");
  assert(parsed.note === "wörld 🌍", "json(): unicode note");
}

// 4. Request bodies consume the same way (parity with Response).
{
  const payload = makeBytes(16384);
  const req = new Request("http://example.com/", {
    method: "POST",
    body: payload,
  });
  const got = new Uint8Array(await req.arrayBuffer());
  assert(got.length === payload.length, "request body size");
  for (let i = 0; i < payload.length; i++) {
    assert(got[i] === payload[i], `request body byte ${i} mismatch`);
  }
}

console.log("large_body_stress.test: all checks passed");
