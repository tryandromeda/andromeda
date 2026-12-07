// URLPattern compilation, test, and exec benchmark.
const pattern = new URLPattern("https://example.com/users/:id(\\d+)/posts/:slug");
for (let i = 0; i < 400; i++) {
  const url = `https://example.com/users/${i}/posts/post-${i}`;
  if (!pattern.test(url)) throw new Error("expected match");
  const match = pattern.exec(url);
  if (match?.pathname.groups.id !== String(i)) throw new Error("group mismatch");
}
