async function main() {
  // 1. Set a cookie. The 302 to /cookies already carries it.
  console.log("GET https://httpbin.org/cookies/set?demo=hello (sets a cookie)");
  const setRes = await fetch("https://httpbin.org/cookies/set?demo=hello");
  console.log("  status:", setRes.status, setRes.statusText);
  const afterSet = await setRes.json() as { cookies: Record<string, string> };
  console.log("  cookies the server saw on the redirected request:", afterSet.cookies);

  // 2. A fresh request to /cookies should carry the stored cookie too.
  console.log("\nGET https://httpbin.org/cookies (separate request)");
  const checkRes = await fetch("https://httpbin.org/cookies");
  const data = await checkRes.json() as { cookies: Record<string, string> };
  console.log("  cookies sent automatically:", data.cookies);

  if (data.cookies.demo === "hello") {
    console.log("\nOK — the cookie persisted across requests and was sent back.");
  } else {
    throw new Error("expected cookie demo=hello to be sent, got " + JSON.stringify(data.cookies));
  }
}

main().catch((err) => {
  console.error("cookies demo failed:", err);
  throw err;
});
