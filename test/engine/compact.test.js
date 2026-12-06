import { describe, expect, it } from 'vitest';
import { compactar, htmlATexto } from '../../src/tools/compact.js';
import { ajustar, serializeResult } from '../../src/tools/result.js';
import { withCacheBreakpoint } from '../../src/model/anthropic.js';
import { FakeMyraypa } from '../../src/connectors/myraypa/fake.js';
import { createMyraypaConnector } from '../../src/connectors/myraypa/index.js';
import { ToolRegistry } from '../../src/tools/registry.js';

describe('compact', () => {
  it('removes empty values but keeps false and 0', () => {
    expect(compactar({ a: null, b: '', c: [], d: {}, e: false, f: 0, g: 'x', h: undefined })).toEqual({ e: false, f: 0, g: 'x' });
  });

  it('shortens ISO dates: no seconds, and just the day if it is UTC midnight', () => {
    expect(compactar({ a: '2026-10-27T13:28:50.536Z', b: '2026-10-27T00:00:00.000Z', c: '2026-10-27' })).toEqual({ a: '2026-10-27T13:28Z', b: '2026-10-27', c: '2026-10-27' });
  });

  it('converts HTML to text and keeps links and marked images', () => {
    expect(htmlATexto('<p>Hola &amp; adiós</p><p>Mira <a href="https://x.es/a">esto</a></p>')).toBe('Hola & adiós\nMira esto (https://x.es/a)');
    expect(compactar({ t: '<p>Texto [imagen 1]</p>' })).toEqual({ t: 'Texto [imagen 1]' });
    expect(compactar({ t: 'a < b y c > d' })).toEqual({ t: 'a < b y c > d' });
  });

  it('turns lists of 3 or more flat objects into columns and rows, and leaves short ones as they are', () => {
    const lista = [{ id: '1', titulo: 'A', prio: 'alta' }, { id: '2', titulo: 'B' }, { id: '3', titulo: 'C', prio: 'baja' }];
    expect(compactar({ tickets: lista })).toEqual({ tickets: { columnas: ['id', 'titulo', 'prio'], filas: [['1', 'A', 'alta'], ['2', 'B', null], ['3', 'C', 'baja']] } });
    expect(compactar({ tickets: lista.slice(0, 2) })).toEqual({ tickets: lista.slice(0, 2) });
    // one level of nested object is flattened with a dot; deeper, the list is left as is
    expect(compactar({ x: [{ a: { b: 1 } }, { a: { b: 2 } }, { a: { b: 3 } }] }).x).toEqual({ columnas: ['a.b'], filas: [[1], [2], [3]] });
    const hondo = [{ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }, { a: { b: { c: 3 } } }];
    expect(compactar({ x: hondo }).x).toEqual(hondo);
  });

  it('the compact form is shorter than the original', () => {
    const lista = Array.from({ length: 10 }, (_, i) => ({ id: String(i), titulo: `Ticket ${i}`, prioridad: 'media', estado: 'En progreso', asignado: 'alex', vencimiento: null }));
    expect(JSON.stringify(compactar({ tickets: lista })).length).toBeLessThan(JSON.stringify({ tickets: lista }).length * 0.6);
  });

  it('truncates long texts indicating how much', () => {
    const r = compactar({ d: 'x'.repeat(100) }, { maxStr: 40 });
    expect(r.d).toMatch(/^x{40}… \[recortado: 60 caracteres más\]$/);
  });
});

describe('serializeResult', () => {
  it('if it does not fit, produces valid JSON by truncating texts and lists, not a broken fragment', () => {
    const grande = { descripcion: 'y'.repeat(20000), comentarios: Array.from({ length: 80 }, (_, i) => ({ autor: 'a', texto: `comentario ${i} ${'z'.repeat(400)}` })) };
    const s = ajustar(grande, 8000);
    expect(s.length).toBeLessThanOrEqual(8000);
    const parsed = JSON.parse(s);
    expect(parsed.recortado).toBeUndefined();
    expect(parsed.descripcion).toMatch(/recortado/);
  });

  it('a result impossible to reduce falls back to a cut with a notice, also as valid JSON', () => {
    const claves = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`k${i}`, i + 1]));
    const parsed = JSON.parse(ajustar(claves, 1000));
    expect(parsed.recortado).toBe(true);
    expect(parsed.aviso).toMatch(/más concreto/);
  });

  it('images still go as a separate block', () => {
    const out = serializeResult({ _imagen: { mediaType: 'image/png', base64: 'AAAA' }, imagen: { n: 1 } });
    expect(out[0].type).toBe('image');
    expect(JSON.parse(out[1].text)).toEqual({ imagen: { n: 1 } });
  });
});

describe('withCacheBreakpoint', () => {
  const marca = { cache_control: { type: 'ephemeral' } };
  it('marks the last block without touching the original', () => {
    const msgs = [{ role: 'user', content: 'hola' }];
    expect(withCacheBreakpoint(msgs)[0].content).toEqual([{ type: 'text', text: 'hola', ...marca }]);
    expect(msgs[0].content).toBe('hola');
    const tr = [{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: '1' }, { type: 'tool_result', tool_use_id: 'b', content: '2' }] }];
    const out = withCacheBreakpoint(tr);
    expect(out[0].content[1]).toMatchObject({ tool_use_id: 'b', ...marca });
    expect(out[0].content[0].cache_control).toBeUndefined();
    expect(tr[0].content[1].cache_control).toBeUndefined();
  });
  it('does not mark reasoning or empty text', () => {
    const a = [{ role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: 's' }] }];
    expect(withCacheBreakpoint(a)).toBe(a);
    const b = [{ role: 'user', content: '' }];
    expect(withCacheBreakpoint(b)).toBe(b);
    expect(withCacheBreakpoint([])).toEqual([]);
  });
});

describe('large attachments', () => {
  const montar = async (config) => {
    const myraypa = new FakeMyraypa();
    const tk = myraypa.tickets.find((t) => t.id === '215');
    tk.adjuntos = [
      { nombre: 'especificacion.pdf', tipo: 'application/pdf', texto: 'contenido corto', tamanoKB: 50 },
      { nombre: 'manual-completo.pdf', tipo: 'application/pdf', texto: 'contenido enorme', tamanoKB: 2048 },
      { nombre: 'foto.heic', tipo: 'image/heic', tamanoKB: 5000 },
    ];
    const registry = new ToolRegistry().registerConnector(createMyraypaConnector({ client: myraypa, config }));
    const run = (name, args, ctx = {}) => registry.get(`myraypa_${name}`).execute(args, { session: {}, user: 'alex', ...ctx });
    return { run };
  };

  it('the listing flags as large only the readable ones above the threshold', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 300 });
    const r = await run('listar_adjuntos_ticket', { ticketId: '215' });
    expect(r.adjuntos.map((a) => a.grande ?? false)).toEqual([false, true, false]);
  });

  it('a small attachment is read without asking', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 300 });
    expect((await run('leer_adjunto_ticket', { ticketId: '215', adjunto: '1' })).contenido).toBe('contenido corto');
  });

  it('a large one asks for confirmation, by number or by name, and reads nothing', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 300 });
    for (const ref of ['2', 'manual']) {
      const r = await run('leer_adjunto_ticket', { ticketId: '215', adjunto: ref });
      expect(r).toMatchObject({ requiereConfirmacion: true, adjunto: 'manual-completo.pdf', tamano: '2,0 MB' });
      expect(r.contenido).toBeUndefined();
    }
  });

  it('with confirmado set to true, or when continuing to read by pages, it reads it', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 300 });
    expect((await run('leer_adjunto_ticket', { ticketId: '215', adjunto: '2', confirmado: true })).contenido).toBe('contenido enorme');
    expect((await run('leer_adjunto_ticket', { ticketId: '215', adjunto: '2', desde: 5 })).contenido).toBeDefined();
  });

  it('in the automatic review it is skipped and never read, even if the model passes confirmado', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 300 });
    for (const confirmado of [undefined, false, true]) {
      const r = await run('leer_adjunto_ticket', { ticketId: '215', adjunto: '2', confirmado }, { automatica: true });
      expect(r).toMatchObject({ omitido: true, adjunto: 'manual-completo.pdf' });
      expect(r.contenido).toBeUndefined();
    }
  });

  it('with threshold 0 there is no limit', async () => {
    const { run } = await montar({ ATTACH_CONFIRM_KB: 0 });
    expect((await run('leer_adjunto_ticket', { ticketId: '215', adjunto: '2' })).contenido).toBe('contenido enorme');
  });
});

describe('HTTP client', () => {
  it('sends comentadosDesde when listing tickets (the review of new comments depends on it)', async () => {
    const { HttpMyraypaClient } = await import('../../src/connectors/myraypa/client.js');
    let url;
    const c = new HttpMyraypaClient({ baseUrl: 'http://x/api', token: 't', fetchImpl: async (u) => { url = String(u); return { ok: true, status: 200, json: async () => ({ tickets: [] }) }; } });
    await c.listTickets({ comentadosDesde: '2026-10-27T13:28:50.536Z', mostrar: 'abiertos' });
    expect(new URL(url).searchParams.get('comentadosDesde')).toBe('2026-10-27T13:28:50.536Z');
  });
});
