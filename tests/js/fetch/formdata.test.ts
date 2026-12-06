// FormData fields and Files round-trip through multipart/form-data (no network).

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`formdata.test: ${msg}`);
}

const fd = new FormData();
fd.append("field", "value1");
fd.append("upload", new File(["file-contents-here"], "note.txt", {
  type: "text/plain",
}));

const req = new Request("https://example.com/", { method: "POST", body: fd });

const ct = req.headers.get("content-type") || "";
assert(
  ct.startsWith("multipart/form-data; boundary="),
  "Content-Type should be multipart/form-data with a boundary",
);

const body = await req.text();
assert(
  body.includes('name="field"') && body.includes("value1"),
  "string field should be present in multipart body",
);
assert(
  body.includes('name="upload"') &&
    body.includes('filename="note.txt"') &&
    body.includes("Content-Type: text/plain"),
  "file part headers should be present",
);
assert(
  body.includes("file-contents-here"),
  "file bytes should be present in multipart body",
);

console.log("formdata.test: all checks passed");
