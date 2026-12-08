// Blob and File construction, slicing, and async reading benchmark.
const payload = new Uint8Array(1024);
for (let i = 0; i < payload.length; i++) payload[i] = 65 + (i % 26);

for (let i = 0; i < 250; i++) {
  const blob = new Blob(["prefix-", payload, "-suffix"], { type: "text/plain" });
  const sliced = blob.slice(7, 519);
  const text = await sliced.text();
  if (text.length !== 512) throw new Error("slice length mismatch");
  const file = new File([sliced], `item-${i}.txt`, { type: "text/plain" });
  const bytes = await file.bytes();
  if (bytes.length !== 512) throw new Error("file bytes mismatch");
}
