/**
 * Child process that reads the text layer of a PDF (stdin: the file; stdout: one JSON line { text } or { error }).
 * It runs apart from the server so that a hostile PDF (a few KB that inflate to GB) can only kill this process:
 * the parent enforces a time limit and a memory limit (extract.js).
 */
import { getDocumentProxy, extractText } from 'unpdf';

const MAX_PAGES = 600;
const MAX_CHARS = 3_000_000;
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const reply = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`, () => process.exit(0));

let pdf;
try {
  pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)));
} catch {
  reply({ error: 'unreadable' });
}
if (pdf.numPages > MAX_PAGES) reply({ error: 'pages' });
const pages = [];
let size = 0;
try {
  const { text } = await extractText(pdf, { mergePages: false });
  for (const t of text) {
    const page = t.replace(/[ \t]+\n/g, '\n').trim();
    if (!page) continue;
    size += page.length;
    if (size > MAX_CHARS) reply({ error: 'chars' });
    pages.push(page);
  }
} catch {
  reply({ error: 'unreadable' });
}
reply({ text: pages.join('\n\n') });
