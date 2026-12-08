const scope = globalThis as any;
let release: (() => void) | undefined;
scope.onmessage = async ({ data }: MessageEvent) => {
  if (data.kind === "release") { release?.(); return; }
  if (data.kind === "hold") {
    await navigator.locks.request(data.name, () => new Promise<void>(resolve => {
      release = resolve;
      scope.postMessage({ kind: "held" });
    }));
    scope.postMessage({ kind: "released" });
  }
};
