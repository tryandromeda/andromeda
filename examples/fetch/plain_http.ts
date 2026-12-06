// Start a local server first, e.g.:
//   python3 -m http.server 8731

const res = await fetch("http://127.0.0.1:8731/");
console.log("status:", res.status, res.statusText);
console.log("content-type:", res.headers.get("content-type"));
const body = await res.text();
console.log("body length:", body.length);
