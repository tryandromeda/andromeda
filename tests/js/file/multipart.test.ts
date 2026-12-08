function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
function equal(actual: unknown, expected: unknown, message: string) { assert(Object.is(actual, expected), `${message}. Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`); }
const form = new FormData();
form.append('field"\nname', 'value\nline\rsolo\r\npaired');
form.append('', 'empty name');
form.append('empty-file', new File([new Uint8Array([0, 255, 13, 10, 1])], '', { type: 'application/octet-stream' }));
form.append('upload', new File(['payload'], 'evil"\r\nInjected: header.txt', { type: 'text/plain' }));
const serialized = await new Request('https://example.test/', { method: 'POST', body: form }).text();
assert(serialized.includes('name="field%22%0D%0Aname"\r\n'), 'Field names must escape quotes and normalize line breaks');
assert(serialized.includes('\r\n\r\nvalue\r\nline\r\nsolo\r\npaired\r\n'), 'Text values normalize line breaks to CRLF');
assert(serialized.includes('filename=""\r\n'), 'An empty filename must remain empty');
assert(serialized.includes('filename="evil%22%0D%0AInjected: header.txt"\r\n'), 'Filenames cannot inject multipart headers');
assert(!serialized.includes('\r\nInjected:'), 'Filename CRLF must never appear as raw header delimiters');
const parsed = await new Response(form).formData();
equal(parsed.get('field"\r\nname'), 'value\r\nline\r\nsolo\r\npaired', 'Field name and value parse after normalization');
equal(parsed.get(''), 'empty name', 'Empty field names are preserved');
const empty = parsed.get('empty-file');
assert(empty instanceof File, 'An empty filename must still produce a File');
equal(empty.name, '', 'The empty filename is preserved when parsing');
equal(JSON.stringify([...await empty.bytes()]), '[0,255,13,10,1]', 'Binary file data is preserved');
equal((parsed.get('upload') as File).name, 'evil"\r\nInjected: header.txt', 'Escaped filename metadata decodes correctly');
const protectedForm = new FormData();
const protectedFile = new File(['real bytes'], 'real.txt', { type: 'text/plain' });
protectedForm.append('real', protectedFile);
Object.defineProperty(protectedForm, 'entries', { value() { throw new Error('Public FormData.entries was invoked'); } });
Object.defineProperty(protectedFile, 'name', { get() { throw new Error('Public filename getter was invoked'); } });
Object.defineProperty(protectedFile, 'type', { get() { throw new Error('Public type getter was invoked'); } });
Object.defineProperty(protectedFile, '_bytes', { value() { throw new Error('Public byte accessor was invoked'); } });
const protectedBody = await new Response(protectedForm).text();
assert(protectedBody.includes('filename="real.txt"'), 'Serialization uses native File metadata');
assert(protectedBody.includes('Content-Type: text/plain\r\n\r\nreal bytes\r\n'), 'Serialization uses native MIME type and bytes');
const incoming = [
  '--edge',
  'Content-Disposition: form-data; filename="trap;name=wrong.txt"; name="actual"',
  'Content-Type: text/plain',
  '',
  'payload',
  '--edge',
  'Content-Disposition: form-data; filename="unnamed.txt"',
  '',
  'missing name',
  '--edge--',
  '',
].join('\r\n');
const incomingForm = await new Response(incoming, {
  headers: { 'Content-Type': 'multipart/form-data; boundary=edge' },
}).formData();
const incomingFile = incomingForm.get('actual');
assert(incomingFile instanceof File, 'A name parameter after filename is recognized');
equal(incomingFile.name, 'trap;name=wrong.txt', 'Quoted parameter content stays inside its parameter');
equal([...incomingForm.keys()].length, 1, 'A filename cannot stand in for a missing name parameter');
const rawMultipart = [
  '--raw',
  'Content-Disposition: form-data; name="file"; filename="plain.txt"',
  '',
  'plain',
  '--raw',
  'Content-Disposition: form-data; name="bom"',
  '',
  '\uFEFFtext',
  '--raw--',
  '',
].join('\r\n');
const rawForm = await new Response(rawMultipart, {
  headers: { 'Content-Type': 'multipart/form-data; boundary=raw' },
}).formData();
equal((rawForm.get('file') as File).type, 'text/plain', 'A missing file part content type defaults to text/plain');
equal(rawForm.get('bom'), '\uFEFFtext', 'Multipart text decoding preserves the UTF-8 BOM');
const intrinsicForm = new FormData();
intrinsicForm.append('native', new File(['contents'], 'native.txt', { type: 'text/plain' }));
const iteratorPrototype = Object.getPrototypeOf(intrinsicForm.entries());
const replacements = [
  [FormData.prototype, 'entries'],
  [iteratorPrototype, 'next'],
  [File.prototype, 'name'],
  [Blob.prototype, 'type'],
  [Blob.prototype, '_bytes'],
] as const;
const descriptors = replacements.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key)!);
try {
  for (const [target, key] of replacements) {
    Object.defineProperty(target, key, { configurable: true, value() { throw new Error('Public multipart operation was invoked'); } });
  }
  const intrinsicBody = await new Request('https://example.test/', { method: 'POST', body: intrinsicForm }).text();
  assert(intrinsicBody.includes('filename="native.txt"'), 'Serialization retains captured native filename getters');
  assert(intrinsicBody.includes('Content-Type: text/plain\r\n\r\ncontents\r\n'), 'Serialization retains captured native operations');
} finally {
  replacements.forEach(([target, key], index) => Object.defineProperty(target, key, descriptors[index]));
}
console.log('Multipart FormData checks passed');
