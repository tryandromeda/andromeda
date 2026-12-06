// Tests for version, navigator.userAgent, and default fetch User-Agent header.

import { exit, version } from "andromeda:process";
import { serve } from "andromeda:http";
import { sleep } from "andromeda:time";

if (typeof version !== "string" || version.length === 0) {
  throw new Error(`Invalid version: ${String(version)}`);
}
if (!/^\d+\.\d+\.\d+/.test(version)) {
  throw new Error(`version is not semver: ${version}`);
}
if (!navigator.userAgent.endsWith(`Andromeda/${version}`)) {
  throw new Error(`navigator.userAgent mismatch: ${navigator.userAgent}`);
}

const PORT = 18203;
const seenUserAgents: string[] = [];

serve((req) => {
  seenUserAgents.push(req.headers.get("user-agent") ?? "");
  return new Response("ok");
}, { hostname: "127.0.0.1", port: PORT });

await sleep(150);

// Default User-Agent uses version.
await fetch(`http://127.0.0.1:${PORT}/default`);
// Explicit User-Agent header is preserved.
await fetch(`http://127.0.0.1:${PORT}/custom`, {
  headers: { "User-Agent": "CustomClient/2.0" },
});

if (seenUserAgents[0] !== `Andromeda/${version}`) {
  throw new Error(`Expected default User-Agent Andromeda/${version}, got ${seenUserAgents[0]}`);
}
if (seenUserAgents[1] !== "CustomClient/2.0") {
  throw new Error(`Expected custom User-Agent CustomClient/2.0, got ${seenUserAgents[1]}`);
}

console.log("version_and_user_agent.test: all checks passed");
exit(0);
