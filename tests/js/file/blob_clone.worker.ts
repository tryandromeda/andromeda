self.addEventListener("message", function(event: MessageEvent) {
  if (this !== globalThis || event.currentTarget !== globalThis || event.target !== globalThis) {
    throw new Error("Worker message listeners must target the worker global");
  }
  const values = event.data;
  self.postMessage({ file: values.file, alias: values.file, blob: values.blob });
});
