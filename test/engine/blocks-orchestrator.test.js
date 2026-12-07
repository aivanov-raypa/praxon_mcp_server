import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineTool } from '../../src/tools/registry.js';
import { setup, stubModel, use } from '../support/helpers.js';

const tabla = { tipo: 'tabla', titulo: 'Oferta', columnas: ['Producto', 'Cantidad'], filas: [['SW9000', '2'], ['Filtro', '10']] };
const hechos = [];

const borradorTool = (extra = {}) =>
  defineTool({
    connector: 'praxon',
    name: 'prueba_correo',
    risk: 'write',
    description: 'Envía un correo (prueba).',
    input: z.object({ para: z.array(z.string().min(1)).min(1), asunto: z.string().min(1), cuerpo: z.string().min(1) }),
    summarize: async (a) => `Voy a enviar un correo a ${a.para.join(', ')}: ${a.asunto}`,
    preview: async (a) => ({ tipo: 'borrador', canal: 'email', ...a }),
    applyEdit: (a, e) => ({ ...a, ...(e.para && { para: e.para }), ...(e.asunto && { asunto: e.asunto }), ...(e.cuerpo && { cuerpo: e.cuerpo }) }),
    execute: async (a) => {
      hechos.push(a);
      return { enviado: true };
    },
    ...extra,
  });

const lineasTool = () =>
  defineTool({
    connector: 'praxon',
    name: 'prueba_oferta',
    risk: 'write',
    description: 'Crea una oferta (prueba).',
    input: z.object({ lineas: z.array(z.object({ producto: z.string(), cantidad: z.number() })).min(1) }),
    summarize: async (a) => `Voy a crear una oferta con ${a.lineas.length} líneas`,
    preview: async (a) => ({ ...tabla, filas: a.lineas.map((l) => [l.producto, String(l.cantidad)]) }),
    applyEdit: (a, e) => ({ lineas: a.lineas.filter((_, i) => !(e.quitar ?? []).includes(i)) }),
    execute: async (a) => {
      hechos.push(a);
      return { creada: true };
    },
  });

const correo = { para: ['cliente@ejemplo.com'], asunto: 'Oferta', cuerpo: 'Hola, adjunto la oferta.' };

function prueba(...messages) {
  hechos.length = 0;
  const s = setup({ model: stubModel(...messages) });
  s.registry.register(borradorTool());
  s.registry.register(lineasTool());
  s.registry.register(
    defineTool({ connector: 'praxon', name: 'prueba_leer', risk: 'read', description: 'Lee datos (prueba).', input: z.object({}), execute: async () => ({ dato: 1, _bloques: [tabla, { tipo: 'basura' }] }) }),
  );
  s.registry.register(borradorTool({ name: 'prueba_fija', applyEdit: undefined }));
  return s;
}

describe('blocks returned by a tool', () => {
  it('reach the app validated and the model only learns how many were shown', async () => {
    const s = prueba([use('praxon_prueba_leer', {})], [{ type: 'text', text: 'Te la dejo en pantalla.' }]);
    await s.orchestrator.handleUserText(s.session, { text: 'enséñame la tabla' }, s.emit);
    expect(s.last('blocks').blocks).toEqual([tabla]);
    const kinds = s.out.map((m) => m.type);
    expect(kinds.indexOf('blocks')).toBeGreaterThan(kinds.indexOf('assistant_chunk')); // under the text...
    expect(kinds.indexOf('blocks')).toBeLessThan(kinds.indexOf('assistant_done')); // ...and before the end of the turn
    const result = s.session.history.find((m) => m.role === 'user' && Array.isArray(m.content)).content[0].content;
    expect(JSON.parse(result)).toMatchObject({ dato: 1, bloques_mostrados: 1, bloques_rechazados: 1 });
    expect(result).not.toContain('Oferta'); // the contents never go back to the model
  });
});

describe('typed confirmations', () => {
  it('a proposal carries what will be done (the draft) and says it can be edited', async () => {
    const s = prueba([use('praxon_prueba_correo', correo)]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda la oferta' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.block).toMatchObject({ tipo: 'borrador', asunto: 'Oferta', para: ['cliente@ejemplo.com'] });
    expect(req.editable).toBe(true);
    expect(hechos).toEqual([]);
  });

  it('runs exactly what the user corrected before confirming, and audits the edited arguments', async () => {
    const s = prueba([use('praxon_prueba_correo', correo)]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda la oferta' }, s.emit);
    const { actionId } = s.last('confirm_request');
    await s.orchestrator.handleConfirm(s.session, { actionId, accepted: true, edicion: { asunto: 'Oferta revisada', cuerpo: 'Texto corregido por mí' } }, s.emit);
    expect(hechos).toEqual([{ ...correo, asunto: 'Oferta revisada', cuerpo: 'Texto corregido por mí' }]);
    expect(s.audit.of('confirm_result').at(-1)).toMatchObject({ outcome: 'accepted', edited: true });
    expect(JSON.stringify(s.audit.of('confirm_result').at(-1).editedArgs)).toContain('Oferta revisada'); // tied to the proposal
  });

  it('a cancel that arrives while an edit is being checked leaves nothing to run', async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    const s = prueba([use('praxon_prueba_correo', correo)]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda la oferta' }, s.emit);
    const { actionId } = s.last('confirm_request');
    const tool = s.registry.get(s.session.pending.actions[0].toolName);
    const original = tool.summarize;
    tool.summarize = async (a, c) => (await gate, original(a, c));
    const confirming = s.orchestrator.handleConfirm(s.session, { actionId, accepted: true, edicion: { asunto: 'Otro' } }, s.emit);
    await new Promise((r) => setTimeout(r, 5)); // the confirmation is now waiting inside summarize
    await s.orchestrator.dropPending(s.session, 'cancelled_by_user');
    release();
    await confirming;
    expect(hechos).toEqual([]);
    expect(s.last('error').code).toBe('edicion_rechazada');
  });

  it('lines taken out of a table are not part of what runs', async () => {
    const s = prueba([use('praxon_prueba_oferta', { lineas: [{ producto: 'SW9000', cantidad: 2 }, { producto: 'Filtro', cantidad: 10 }, { producto: 'Junta', cantidad: 1 }] })]);
    await s.orchestrator.handleUserText(s.session, { text: 'haz la oferta' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.block.filas).toHaveLength(3);
    await s.orchestrator.handleConfirm(s.session, { actionId: req.actionId, accepted: true, edicion: { quitar: [1] } }, s.emit);
    expect(hechos).toEqual([{ lineas: [{ producto: 'SW9000', cantidad: 2 }, { producto: 'Junta', cantidad: 1 }] }]);
  });

  it('an invalid edit changes nothing and the proposal stays pending', async () => {
    const s = prueba([use('praxon_prueba_oferta', { lineas: [{ producto: 'SW9000', cantidad: 2 }] })]);
    await s.orchestrator.handleUserText(s.session, { text: 'haz la oferta' }, s.emit);
    const { actionId } = s.last('confirm_request');
    await s.orchestrator.handleConfirm(s.session, { actionId, accepted: true, edicion: { quitar: [0] } }, s.emit); // would leave no lines
    expect(s.last('error').message).toMatch(/cambios no son válidos/);
    expect(hechos).toEqual([]);
    await s.orchestrator.handleConfirm(s.session, { actionId, accepted: true }, s.emit); // still confirmable as proposed
    expect(hechos).toEqual([{ lineas: [{ producto: 'SW9000', cantidad: 2 }] }]);
  });

  it('a tool that does not declare edits refuses them and keeps the proposal pending', async () => {
    const s = prueba([use('praxon_prueba_fija', correo)]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda la oferta' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.editable).toBe(false);
    await s.orchestrator.handleConfirm(s.session, { actionId: req.actionId, accepted: true, edicion: { asunto: 'Otro' } }, s.emit);
    expect(s.last('error').message).toMatch(/no admite cambios/);
    expect(hechos).toEqual([]);
    expect(s.session.pending?.actionId).toBe(req.actionId);
  });

  it('declining ignores any edit and runs nothing', async () => {
    const s = prueba([use('praxon_prueba_correo', correo)]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda la oferta' }, s.emit);
    await s.orchestrator.handleConfirm(s.session, { actionId: s.last('confirm_request').actionId, accepted: false, edicion: { asunto: 'x' } }, s.emit);
    expect(hechos).toEqual([]);
  });

  it('a batch of several changes shows no block: nothing to edit one by one', async () => {
    const s = prueba([use('praxon_prueba_correo', correo, 'a'), use('praxon_prueba_correo', { ...correo, asunto: 'Otra' }, 'b')]);
    await s.orchestrator.handleUserText(s.session, { text: 'manda dos' }, s.emit);
    const req = s.last('confirm_request');
    expect(req.block).toBeUndefined();
    await s.orchestrator.handleConfirm(s.session, { actionId: req.actionId, accepted: true, edicion: { asunto: 'x' } }, s.emit);
    expect(s.last('error').message).toMatch(/no admite cambios/);
    expect(hechos).toEqual([]);
  });
});
