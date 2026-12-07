import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { KnowledgeError } from './service.js';

export const MAX_FILE_BYTES = 15 * 1024 * 1024;
const PDF_MAGIC = Buffer.from('%PDF-');
const WORKER = new URL('./pdf_worker.js', import.meta.url);
const LIMITS = { timeoutMs: 30_000, maxRssMb: 1024 };
const MESSAGES = {
  unreadable: 'No se ha podido leer el PDF (dañado o protegido con contraseña).',
  pages: 'El PDF tiene demasiadas páginas (máximo 600): divídelo.',
  chars: 'El PDF tiene demasiado texto: divídelo.',
  limits: 'El PDF consume demasiados recursos al leerlo (¿archivo malformado?).',
  empty: 'El PDF no tiene capa de texto (¿escaneado?). Conviértelo a texto con OCR antes de subirlo.',
};

/**
 * Text of an uploaded file for the knowledge base: plain text, Markdown or PDF. Nothing else is accepted
 * (no Word, no images): the type is decided by the CONTENT, never by the name given by the client.
 * PDFs without a text layer (scanned) are refused: there is no OCR, and indexing an empty document would be misleading.
 * `limits` exists for tests.
 */
export async function extractText({ data, filename = '', limits = {} }) {
  if (!Buffer.isBuffer(data) || !data.length) throw new KnowledgeError('El archivo está vacío.');
  if (data.length > MAX_FILE_BYTES) throw new KnowledgeError('El archivo supera los 15 MB.');
  if (data.subarray(0, 1024).includes(PDF_MAGIC)) return { text: await queued(() => pdfText(data, { ...LIMITS, ...limits })), format: 'pdf' };
  if (/\.(txt|md|markdown)$/i.test(filename) && !data.subarray(0, 4096).includes(0)) return { text: data.toString('utf8'), format: 'text' };
  throw new KnowledgeError('Formato no admitido: solo PDF, TXT o Markdown.');
}

/** One PDF at a time: a second one waits instead of adding memory pressure. */
let tail = Promise.resolve();
function queued(job) {
  const run = tail.then(job, job);
  tail = run.catch(() => {});
  return run;
}

function pdfText(data, { timeoutMs, maxRssMb }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--max-old-space-size=512', WORKER.pathname.replace(/^\/([A-Za-z]:)/, '$1')], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    let done = false;
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(watch);
      child.kill('SIGKILL');
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new KnowledgeError(MESSAGES.limits)), timeoutMs);
    // Memory watchdog (Linux): the heap limit does not cover the buffers a PDF inflates into.
    const watch = setInterval(async () => {
      const rss = await readFile(`/proc/${child.pid}/status`, 'utf8').then((s) => Number(/VmRSS:\s+(\d+) kB/.exec(s)?.[1] ?? 0) / 1024, () => 0);
      if (rss > maxRssMb) finish(new KnowledgeError(MESSAGES.limits));
    }, 100);
    child.stdout.on('data', (c) => {
      out += c;
      if (out.length > 8_000_000) finish(new KnowledgeError(MESSAGES.chars));
    });
    child.on('error', () => finish(new KnowledgeError(MESSAGES.unreadable)));
    child.on('close', () => {
      try {
        const r = JSON.parse(out);
        if (r.error) return finish(new KnowledgeError(MESSAGES[r.error] ?? MESSAGES.unreadable));
        if (r.text.replace(/\s/g, '').length < 20) return finish(new KnowledgeError(MESSAGES.empty));
        finish(null, r.text);
      } catch {
        finish(new KnowledgeError(MESSAGES.limits)); // killed or crashed without an answer
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(data);
  });
}
