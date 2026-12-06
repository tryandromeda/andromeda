// URL.hostname / .host must work for IP-literal hosts, not just domains.

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`url_host.test: ${msg}`);
}

{
  const u = new URL("http://127.0.0.1:8080/path?q=1");
  assert(u.hostname === "127.0.0.1", `IPv4 hostname, got "${u.hostname}"`);
  assert(u.host === "127.0.0.1:8080", `IPv4 host, got "${u.host}"`);
  assert(u.port === "8080", `port, got "${u.port}"`);
}

{
  const u = new URL("https://example.com/x");
  assert(u.hostname === "example.com", `domain hostname, got "${u.hostname}"`);
}

console.log("url_host.test: all checks passed");
