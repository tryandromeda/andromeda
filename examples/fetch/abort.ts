
// 1. Cancel an in-flight request after 100ms.
const controller = new AbortController();
setTimeout(() => controller.abort(), 100);
try {
  await fetch("https://httpbin.org/delay/5", { signal: controller.signal });
} catch (err: any) {
  console.log("aborted:", err.name); // AbortError
}

// 2. Give a request a 200ms deadline.
try {
  await fetch("https://httpbin.org/delay/5", { signal: AbortSignal.timeout(200) });
} catch (err: any) {
  console.log("timed out:", err.name); // TimeoutError
}
