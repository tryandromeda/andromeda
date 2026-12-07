function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
const file = new File([new Uint8Array([0, 1, 255])], "clone.dat", { type: "application/octet-stream", lastModified: 12345 });
const blob = new Blob(["clone text"], { type: "text/plain" });
const original = { file, alias: file, blob };
Object.defineProperty(file, "name", { get() { throw new Error("Cloning must read internal File metadata"); } });
Object.setPrototypeOf(blob, null);
assert(Object.getPrototypeOf(blob) === null, "Native objects must allow a null prototype");
async function verify(copy: typeof original) {
  assert(copy.file !== file && copy.file instanceof File && copy.file instanceof Blob, "Clone must restore File and Blob brands");
  assert(copy.file === copy.alias, "Repeated File references must retain identity");
  assert(copy.file.name === "clone.dat" && copy.file.lastModified === 12345, "File metadata must survive cloning");
  assert(copy.file.type === "application/octet-stream", "File MIME type must survive cloning");
  assert(JSON.stringify([...await copy.file.bytes()]) === "[0,1,255]", "File bytes must survive cloning");
  assert(copy.blob instanceof Blob && copy.blob !== blob, "Blob clone must ignore a changed prototype");
  assert(await copy.blob.text() === "clone text" && copy.blob.type === "text/plain", "Blob bytes and MIME type must survive cloning");
}
await verify(structuredClone(original));
let inspected = false;
const form = new FormData();
Object.defineProperty(form, "constructor", { get() { inspected = true; throw new Error("Must not inspect platform objects"); } });
try { structuredClone(form); throw new Error("FormData must not be cloned"); }
catch (error) { assert(error instanceof DOMException && error.name === "DataCloneError", "Unsupported platform objects must throw DataCloneError"); }
assert(!inspected, "Structured clone must not inspect unsupported platform object properties");
const worker = new Worker(new URL("./blob_clone.worker.ts", import.meta.url), { type: "module" });
let timeout: ReturnType<typeof setTimeout> | undefined;
try {
  const result = new Promise<typeof original>((resolve, reject) => {
    worker.onmessage = event => resolve(event.data);
    worker.onerror = event => reject(new Error(event.message));
    timeout = setTimeout(() => reject(new Error("Blob worker clone timed out")), 5000);
  });
  worker.postMessage(original);
  await verify(await result);
} finally {
  if (timeout !== undefined) clearTimeout(timeout);
  worker.terminate();
}
console.log("Blob and File structured clone checks passed");
