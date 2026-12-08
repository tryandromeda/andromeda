// URL and URLSearchParams parsing, mutation, and serialization benchmark.
for (let i = 0; i < 400; i++) {
  const u = new URL(
    `https://user:pass@example.com:8443/api/v1/items/${i}?z=1&a=2&m=3#top`,
  );
  const _parts =
    u.protocol + u.hostname + u.port + u.pathname + u.search + u.hash + u.origin;
  u.pathname = `/api/v2/users/${i}`;
  u.searchParams.append("b", "4");
  u.searchParams.set("m", "30");
  u.searchParams.delete("z");
  u.searchParams.sort();
  const _href = u.href;
}
