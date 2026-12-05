// Tests for the unified FsExt filesystem operations (sync, async, FsFile, binary, and typed errors).

const dir = `/tmp/andromeda-unified-fs-${Date.now()}`;
await Andromeda.mkdirAll(`${dir}/nested/sub`);
if (!(await Andromeda.exists(`${dir}/nested/sub`))) {
  throw new Error("mkdirAll or exists failed");
}
if (!Andromeda.existsSync(`${dir}/nested/sub`)) {
  throw new Error("existsSync failed");
}
if (Andromeda.existsSync(`${dir}/missing`)) {
  throw new Error("existsSync returned true for nonexistent path");
}

// Text files (sync and async).
const textPath = `${dir}/hello.txt`;
Andromeda.writeTextFileSync(textPath, "sync-text");
if (Andromeda.readTextFileSync(textPath) !== "sync-text") {
  throw new Error("readTextFileSync mismatch");
}
await Andromeda.writeTextFile(textPath, "async-text");
if ((await Andromeda.readTextFile(textPath)) !== "async-text") {
  throw new Error("readTextFile mismatch");
}

// Non-UTF-8 binary files (sync and async).
const binPath = `${dir}/bytes.bin`;
const bytesA = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
Andromeda.writeFileSync(binPath, bytesA);
const readSync = Andromeda.readFileSync(binPath);
if (readSync.length !== bytesA.length || readSync[0] !== 0x00 || readSync[5] !== 0xff) {
  throw new Error("writeFileSync/readFileSync binary mismatch");
}
const bytesB = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
await Andromeda.writeFile(binPath, bytesB);
const readAsync = await Andromeda.readFile(binPath);
if (readAsync.length !== 4 || readAsync[0] !== 0xde || readAsync[3] !== 0xef) {
  throw new Error("writeFile/readFile binary mismatch");
}

// copyFile (sync and async).
const copySync = `${dir}/copy-sync.bin`;
const copyAsync = `${dir}/copy-async.bin`;
Andromeda.copyFileSync(binPath, copySync);
await Andromeda.copyFile(binPath, copyAsync);
if (
  Andromeda.readFileSync(copySync).length !== 4 ||
  (await Andromeda.readFile(copyAsync)).length !== 4
) {
  throw new Error("copyFile mismatch");
}

// FsFile open, write, seek, read, stat, truncate, sync, close.
const handlePath = `${dir}/handle.bin`;
const enc = new TextEncoder();
const dec = new TextDecoder();
const f = await Andromeda.open(handlePath, { read: true, write: true, create: true, truncate: true });
await f.write(enc.encode("abcdef012345"));
await f.seek(6, Andromeda.SeekMode.Start);
const buf = new Uint8Array(6);
const n = await f.read(buf);
if (n !== 6 || dec.decode(buf) !== "012345") {
  throw new Error(`FsFile seek/read mismatch: n=${n}`);
}
const info = await f.stat();
if (!info.isFile || info.size !== 12) {
  throw new Error(`FsFile stat mismatch: size=${info.size}`);
}
await f.truncate(6);
if ((await f.stat()).size !== 6) {
  throw new Error("FsFile truncate failed");
}
await f.sync();
f.close();

// readDirSync and async readDir.
const syncNames = Andromeda.readDirSync(dir).map((e) => e.name).sort();
const asyncNames: string[] = [];
for await (const entry of Andromeda.readDir(dir)) {
  asyncNames.push(entry.name);
}
asyncNames.sort();
if (syncNames.join(",") !== asyncNames.join(",") || !syncNames.includes("handle.bin")) {
  throw new Error("readDir/readDirSync mismatch");
}

// Typed Andromeda.errors.NotFound on missing file.
let gotNotFound = false;
try {
  await Andromeda.readTextFile(`${dir}/does-not-exist.txt`);
} catch (err) {
  gotNotFound = err instanceof Andromeda.errors.NotFound;
}
if (!gotNotFound) {
  throw new Error("Expected Andromeda.errors.NotFound");
}

// removeAll (async and sync).
await Andromeda.removeAll(`${dir}/nested`);
if (Andromeda.existsSync(`${dir}/nested`)) {
  throw new Error("removeAll failed");
}
Andromeda.removeAllSync(dir);
if (Andromeda.existsSync(dir)) {
  throw new Error("removeAllSync failed");
}

console.log("unified_fs.test: all checks passed");
Andromeda.exit(0);
