const G = globalThis as any;

async function main() {
  const origin = "https://httpbin.org:443";
  G.__poolClear?.();

  console.log("Three sequential GETs to https://httpbin.org/get\n");

  for (let i = 1; i <= 3; i++) {
    const t = Date.now();
    const res = await fetch("https://httpbin.org/get");
    await res.text();
    const ms = Date.now() - t;
    const pooled = G.__poolSize ? G.__poolSize(origin) : "(n/a)";
    console.log(
      "  request " + i + ": status " + res.status + ", " + ms +
        " ms, pooled idle connections for origin = " + pooled,
    );
  }

  console.log("");
  if (G.__poolSize && G.__poolSize(origin) === 1) {
    console.log(
      "OK — all three requests shared a single pooled connection " +
        "(the pool holds 1 idle connection, not 3).",
    );
  } else {
    console.log(
      "Note: pool introspection unavailable or connection not reused " +
        "(server may have sent Connection: close).",
    );
  }
}

main().catch((err) => {
  console.error("keepalive demo failed:", err);
  throw err;
});
