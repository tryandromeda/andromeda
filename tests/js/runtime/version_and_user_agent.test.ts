// Tests for Andromeda.version, navigator.userAgent, and default fetch User-Agent header.

if (typeof Andromeda.version !== "string" || Andromeda.version.length === 0) {
  throw new Error(`Invalid Andromeda.version: ${String(Andromeda.version)}`);
}
if (!/^\d+\.\d+\.\d+/.test(Andromeda.version)) {
  throw new Error(`Andromeda.version is not semver: ${Andromeda.version}`);
}
if (!navigator.userAgent.endsWith(`Andromeda/${Andromeda.version}`)) {
  throw new Error(`navigator.userAgent mismatch: ${navigator.userAgent}`);
}

const PORT = 18203;
const seenUserAgents: string[] = [];

Andromeda.serve((req) => {
  seenUserAgents.push(req.headers.get("user-agent") ?? "");
  return new Response("ok");
}, { hostname: "127.0.0.1", port: PORT });

await Andromeda.sleep(150);

// Default User-Agent uses Andromeda.version.
await fetch(`http://127.0.0.1:${PORT}/default`);
// Explicit User-Agent header is preserved.
await fetch(`http://127.0.0.1:${PORT}/custom`, {
  headers: { "User-Agent": "CustomClient/2.0" },
});

if (seenUserAgents[0] !== `Andromeda/${Andromeda.version}`) {
  throw new Error(`Expected default User-Agent Andromeda/${Andromeda.version}, got ${seenUserAgents[0]}`);
}
if (seenUserAgents[1] !== "CustomClient/2.0") {
  throw new Error(`Expected custom User-Agent CustomClient/2.0, got ${seenUserAgents[1]}`);
}

console.log("version_and_user_agent.test: all checks passed");
Andromeda.exit(0);
