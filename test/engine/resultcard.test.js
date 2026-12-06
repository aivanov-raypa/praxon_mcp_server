import { describe, expect, it } from 'vitest';
import { setup, stubModel, use } from '../support/helpers.js';
import { Orchestrator } from '../../src/engine/orchestrator.js';
import { Session } from '../../src/engine/session.js';
import { config } from '../support/helpers.js';

describe('result card after confirming', () => {
  it('after accepting, the app receives a card with what was done and the undo hint', async () => {
    const s = setup();
    const model = stubModel(
      [use('myraypa_actualizar_ticket', { ticketId: '214', prioridad: 'alta' })],
      [{ type: 'text', text: 'Hecho.' }],
    );
    const orch = new Orchestrator({ model, registry: s.registry, audit: s.audit, config, systemPrompt: 'test' });
    const session = new Session('sesion-de-prueba-1', 'alex');
    session.groups = ['base', 'tickets', 'agentes', 'google'];
    const out = [];
    await orch.handleUserText(session, { text: 'sube el 214 a alta', requestId: 'r1' }, (m) => out.push(m));
    const req = out.find((m) => m.type === 'confirm_request');
    expect(req).toBeTruthy();
    await orch.handleConfirm(session, { actionId: req.actionId, accepted: true }, (m) => out.push(m));
    const card = out.find((m) => m.type === 'card');
    expect(card.titulo).toBe('Hecho');
    expect(card.filas[0]).toMatchObject({ estado: 'ok' });
    expect(card.filas.at(-1).etiqueta).toBe('Deshacer');
  });

  it('if you reject, there is no card', async () => {
    const s = setup();
    const model = stubModel([use('myraypa_actualizar_ticket', { ticketId: '214', prioridad: 'alta' })], [{ type: 'text', text: 'Vale.' }]);
    const orch = new Orchestrator({ model, registry: s.registry, audit: s.audit, config, systemPrompt: 'test' });
    const session = new Session('sesion-de-prueba-1', 'alex');
    session.groups = ['base', 'tickets', 'agentes', 'google'];
    const out = [];
    await orch.handleUserText(session, { text: 'sube el 214', requestId: 'r1' }, (m) => out.push(m));
    const req = out.find((m) => m.type === 'confirm_request');
    await orch.handleConfirm(session, { actionId: req.actionId, accepted: false }, (m) => out.push(m));
    expect(out.some((m) => m.type === 'card')).toBe(false);
  });
});
