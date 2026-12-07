import { describe, expect, it } from 'vitest';
import { screenTools } from '../../src/tools/screen.js';

const [tool] = screenTools();
const OPEN = 1;
const fakeWs = () => ({ OPEN, readyState: OPEN, sent: [], send(m) { this.sent.push(JSON.parse(m)); } });

describe('mostrar_en_pantalla', () => {
  it('is read-only and is named praxon_mostrar_en_pantalla', () => {
    expect(tool.name).toBe('praxon_mostrar_en_pantalla');
    expect(tool.risk).toBe('read');
  });

  it('sends the card to the app of the session', async () => {
    const ws = fakeWs();
    const args = tool.input.parse({ titulo: 'Tickets abiertos', filas: [{ etiqueta: 'Faltantes OF', valor: 'Alta', estado: 'atencion' }, { etiqueta: 'Alarmas' }] });
    expect(await tool.execute(args, { session: { connection: ws } })).toEqual({ mostrada: true });
    expect(ws.sent).toEqual([{ type: 'card', titulo: 'Tickets abiertos', filas: [{ etiqueta: 'Faltantes OF', valor: 'Alta', estado: 'atencion' }, { etiqueta: 'Alarmas', valor: '' }] }]);
  });

  it('with no screen connected it tells the model so it can say it by voice', async () => {
    const r = await tool.execute(tool.input.parse({ titulo: 't', filas: [{ etiqueta: 'a' }] }), { session: {} });
    expect(r.mostrada).toBe(false);
  });

  it('rejects empty cards, with too many rows or unknown states', () => {
    expect(tool.input.safeParse({ titulo: 't', filas: [] }).success).toBe(false);
    expect(tool.input.safeParse({ titulo: 't', filas: Array.from({ length: 15 }, () => ({ etiqueta: 'x' })) }).success).toBe(false);
    expect(tool.input.safeParse({ titulo: 't', filas: [{ etiqueta: 'x', estado: 'rojo' }] }).success).toBe(false);
  });
});

describe('mostrar_bloques', () => {
  const bloques = screenTools().find((t) => t.name === 'praxon_mostrar_bloques');
  it('is read-only and hands the blocks to the orchestrator (it sends nothing by itself)', async () => {
    expect(bloques.risk).toBe('read');
    const args = bloques.input.parse({ bloques: [{ tipo: 'tabla', titulo: 'T', columnas: ['A'], filas: [['1']] }] });
    expect(await bloques.execute(args)).toEqual({ _bloques: args.bloques });
  });
  it('the model cannot make up a citation', () => {
    expect(bloques.input.safeParse({ bloques: [{ tipo: 'cita', titulo: 'Manual', fragmento: 'inventado' }] }).success).toBe(false);
  });
});
