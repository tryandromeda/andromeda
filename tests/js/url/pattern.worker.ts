const pattern = new URLPattern("https://:sub.example.test/users/:id");
const result = pattern.exec("https://api.example.test/users/42");
(globalThis as any).postMessage({
  sub: result?.hostname.groups.sub,
  id: result?.pathname.groups.id,
});
