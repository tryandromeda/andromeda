let checksum = 0;
for (let iteration = 0; iteration < 500; iteration += 1) {
  const url = new URL(`https://example.com/items/${iteration}?sort=name&limit=20`);
  url.searchParams.set("page", String(iteration % 10));
  checksum += url.pathname.length + url.searchParams.get("sort").length + url.href.length;
}
console.log(checksum);
