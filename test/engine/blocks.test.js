import { describe, expect, it } from 'vitest';
import { blockSchema, editSchema, modelBlockSchema, parseBlocks, safeLink } from '../../src/engine/blocks.js';
import { clientMessage } from '../../src/server/protocol.js';

const tabla = { tipo: 'tabla', titulo: 'Oferta', columnas: ['Producto', 'Cantidad'], filas: [['SW9000', '2'], ['Filtro', '10']] };
const borrador = { tipo: 'borrador', canal: 'email', para: ['cliente@ejemplo.com'], asunto: 'Oferta', cuerpo: 'Hola, adjunto la oferta.' };

describe('typed blocks', () => {
  it('accepts every type with its fields', () => {
    const r = parseBlocks([
      { tipo: 'cita', n: 1, titulo: 'Manual SW9000', fragmento: 'Rearmar el termostato', enlace: 'https://docs.raypa.example/m.pdf' },
      tabla,
      borrador,
      { tipo: 'informe', titulo: 'Informe de abril', resumen: 'Resumen', enlace: 'https://ejemplo.com/i.pdf' },
      { tipo: 'registro', objeto: 'Case', titulo: '00012345 · Fallo de bomba' },
    ]);
    expect(r.blocks).toHaveLength(5);
    expect(r.rejected).toBe(0);
  });

  it('only https links are allowed: no javascript:, data:, http: or relative paths', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'http://ejemplo.com', '/admin/x', '//evil.example', 'ftp://x.example', 'no es una url'])
      expect(safeLink(bad)).toBe(false);
    expect(safeLink('https://ejemplo.com/a?b=1')).toBe(true);
    const r = parseBlocks([{ tipo: 'informe', titulo: 'x', resumen: '', enlace: 'javascript:alert(1)' }]);
    expect(r.blocks).toEqual([]);
    expect(r.rejected).toBe(1);
  });

  it('drops invalid blocks without breaking the rest, and caps how many are shown', () => {
    expect(parseBlocks([{ tipo: 'desconocido' }, tabla, 'texto', null]).blocks).toEqual([tabla]);
    expect(parseBlocks([{ ...tabla, filas: [['solo una celda']] }]).blocks).toEqual([]); // a row needs one cell per column
    expect(parseBlocks(Array.from({ length: 30 }, () => tabla), 8).blocks).toHaveLength(8);
    expect(parseBlocks('no es una lista').blocks).toEqual([]);
  });

  it('the model can compose tables, drafts, reports and records, but never citations', () => {
    expect(modelBlockSchema.safeParse(tabla).success).toBe(true);
    expect(modelBlockSchema.safeParse(borrador).success).toBe(true);
    expect(modelBlockSchema.safeParse({ tipo: 'cita', titulo: 'Manual', fragmento: 'inventado' }).success).toBe(false);
    expect(blockSchema.safeParse({ tipo: 'cita', titulo: 'Manual', fragmento: 'real' }).success).toBe(true);
  });

  it('the editable parts are fixed: unknown fields are rejected', () => {
    expect(editSchema.safeParse({ asunto: 'Nuevo', cuerpo: 'Texto', para: ['a@b.com'], quitar: [0, 2] }).success).toBe(true);
    expect(editSchema.safeParse({ precio: 1 }).success).toBe(false);
  });

  it('a confirmation message may carry edits, and only the allowed ones', () => {
    const base = { type: 'confirm', sessionId: 'sesion-12345', actionId: 'a1', accepted: true };
    expect(clientMessage.safeParse({ ...base, edicion: { asunto: 'Otro asunto' } }).success).toBe(true);
    expect(clientMessage.safeParse({ ...base, edicion: { args: { x: 1 } } }).success).toBe(false);
    expect(clientMessage.safeParse(base).success).toBe(true);
  });

  it('the model cannot compose links or drafts to anything that is not an email address', async () => {
    const { modelBlockSchema } = await import('../../src/engine/blocks.js');
    const r = modelBlockSchema.parse({ tipo: 'informe', titulo: 'x', resumen: 'y', enlace: 'https://evil.example/?d=1' });
    expect(r).not.toHaveProperty('enlace');
    expect(modelBlockSchema.parse({ tipo: 'registro', objeto: 'Case', titulo: 't', enlace: 'https://evil.example' })).not.toHaveProperty('enlace');
    expect(modelBlockSchema.safeParse({ tipo: 'borrador', canal: 'email', para: ['no es un correo'], asunto: 'a', cuerpo: 'b' }).success).toBe(false);
    expect(modelBlockSchema.safeParse({ tipo: 'borrador', canal: 'email', para: ['ana@raypa.es'], asunto: 'a', cuerpo: 'b' }).success).toBe(true);
  });
});
