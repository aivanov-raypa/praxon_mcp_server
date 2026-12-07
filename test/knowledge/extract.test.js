import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractText } from '../../src/knowledge/extract.js';
import { KnowledgeError } from '../../src/knowledge/service.js';

/** Minimal one-page PDF with a text layer (or empty when `text` is null), with a correct xref table. */
function pdf(text) {
  const stream = text ? `BT /F1 12 Tf 50 700 Td (${text}) Tj ET` : '';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/** A one-page PDF whose content stream is Flate-compressed spaces: tiny file, large once inflated. */
function bomb(megabytes) {
  const stream = deflateSync(Buffer.alloc(megabytes * 1024 * 1024, ' '));
  const parts = [
    '%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
    `4 0 obj\n<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`,
  ];
  return Buffer.concat([Buffer.from(parts.join(''), 'latin1'), stream, Buffer.from('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Size 5 >>\n%%EOF', 'latin1')]);
}

describe('extractText', () => {
  it.runIf(process.platform === 'linux')('a PDF that inflates to hundreds of MB is stopped by the memory limit, not by the server', async () => {
    await expect(extractText({ data: bomb(300), filename: 'bomba.pdf', limits: { maxRssMb: 200, timeoutMs: 20_000 } })).rejects.toThrow(/recursos/);
  }, 30_000);
  it('several PDFs at once are read one after another', async () => {
    const results = await Promise.all([1, 2, 3].map((n) => extractText({ data: pdf(`Documento numero ${n} con texto suficiente`), filename: 'a.pdf' })));
    expect(results.map((r) => r.text)).toEqual([1, 2, 3].map((n) => expect.stringContaining(`numero ${n}`)));
  });
  it('reads the text layer of a PDF', async () => {
    const r = await extractText({ data: pdf('Rearmar el termostato de seguridad del SW9000'), filename: 'manual.pdf' });
    expect(r.format).toBe('pdf');
    expect(r.text).toContain('termostato de seguridad');
  });
  it('decides by content, not by name: a PDF named .txt is read as PDF', async () => {
    expect((await extractText({ data: pdf('Texto de prueba suficientemente largo'), filename: 'a.txt' })).format).toBe('pdf');
  });
  it('refuses a PDF without text layer, a damaged one, and other formats', async () => {
    await expect(extractText({ data: pdf(null), filename: 'scan.pdf' })).rejects.toThrow(/capa de texto/);
    await expect(extractText({ data: Buffer.from('%PDF-1.4 basura'), filename: 'x.pdf' })).rejects.toBeInstanceOf(KnowledgeError);
    await expect(extractText({ data: Buffer.from([0x50, 0x4b, 3, 4, 0, 0]), filename: 'a.docx' })).rejects.toThrow(/Formato/);
    await expect(extractText({ data: Buffer.from([1, 2, 0, 3]), filename: 'a.txt' })).rejects.toThrow(/Formato/);
    await expect(extractText({ data: Buffer.alloc(0), filename: 'a.txt' })).rejects.toThrow(/vacío/);
  });
  it('accepts plain text and Markdown by extension', async () => {
    expect(await extractText({ data: Buffer.from('# Guía\n\nPasos de instalación'), filename: 'guia.md' })).toMatchObject({ format: 'text' });
  });
});
