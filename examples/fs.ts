// Basic file operations example for Andromeda
// This file demonstrates the core filesystem capabilities of Andromeda

// ----------------- WRITING FILES -----------------

// Write the raven file
import {
  copyFile,
  exists,
  mkdir,
  readFile,
  readTextFile,
  remove,
  removeAll,
  rename,
  writeFile,
  writeTextFile,
} from "andromeda:fs";
import { args, env } from "andromeda:process";

const poem = `Once upon a midnight dreary, while I pondered, weak and weary,
Over many a quaint and curious volume of forgotten lore-
    While I nodded, nearly napping, suddenly there came a tapping,
As of some one gently rapping, rapping at my chamber door.
"'Tis some visitor," I muttered, "tapping at my chamber door-
            Only this and nothing more."`;

await writeTextFile("raven.txt", poem);
console.log("Poem written to raven.txt");

// Write binary data
const binaryData = new Uint8Array([104, 101, 108, 108, 111]); // "hello" in ASCII
await writeFile("binary.dat", binaryData);
console.log("Binary data written to binary.dat");

// ----------------- READING FILES -----------------

// Read the poem back
const readPoem = await readTextFile("raven.txt");
console.log("Read from file:");
console.log(readPoem);

// Read binary data back
const readBinary = await readFile("binary.dat");
console.log("Read binary data:", readBinary);

// ----------------- CHECKING FILE EXISTENCE -----------------

// Check if files exist
console.log("Does raven.txt exist?", await exists("raven.txt"));
console.log(
  "Does nonexistent.txt exist?",
  await exists("nonexistent.txt"),
);

// ----------------- DIRECTORY OPERATIONS -----------------

// Create a directory
try {
  await mkdir("test_dir");
  console.log("Created test_dir directory");
  // deno-lint-ignore no-explicit-any
} catch (e: any) {
  console.log("Directory may already exist:", e.message);
}

// Write a file in the new directory
await writeTextFile("test_dir/hello.txt", "Hello from Andromeda!");
console.log("Created file in test_dir/hello.txt");

console.log(
  "Directory listing not yet available - internal function not registered",
);

// ----------------- FILE OPERATIONS -----------------

// Copy a file
await copyFile("raven.txt", "raven_copy.txt");
console.log("Copied raven.txt to raven_copy.txt");

// Rename a file
await rename("raven_copy.txt", "poe_poem.txt");
console.log("Renamed raven_copy.txt to poe_poem.txt");

console.log("File stats not yet available - internal function not registered");

// ----------------- CLEANUP -----------------

// Remove files
await remove("binary.dat");
console.log("Removed binary.dat");

// Remove directory recursively
await removeAll("test_dir");
console.log("Removed test_dir and its contents");

// ----------------- DEMONSTRATION COMPLETE -----------------
console.log("\nFile system operations demonstration complete!");
console.log("Files remaining: raven.txt, poe_poem.txt");

// Output environment info
console.log("\nEnvironment Information:");
console.log("Runtime args:", args);
console.log("USER env variable:", env.get("USER"));
console.log("Available env variables:", env.keys());
