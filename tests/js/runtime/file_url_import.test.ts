import { mkdirAll, remove, writeTextFile } from "andromeda:fs";
import { cwd } from "andromeda:process";

await Promise.resolve();
const directory = `${cwd()}/.file-url-import-${Date.now()}-${Math.random()}`;
await mkdirAll(directory);
try {
  const path = `${directory}/space # unicode é.ts`;
  await writeTextFile(path, 'export const marker = { value: 42 };');
  const specifier = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
  const fromUrl = await import(specifier);
  const fromPath = await import(path);
  if (fromUrl.marker.value !== 42 || fromUrl.marker !== fromPath.marker) {
    throw new Error("File URLs and local paths did not resolve to the same module");
  }
  console.log("PASS encoded file URLs share the filesystem module cache");
} finally {
  await remove(directory, { recursive: true });
}
