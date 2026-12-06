import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ToolControl } from '../../src/tools/control.js';
import { Orchestrator } from '../../src/engine/orchestrator.js';
import { Session } from '../../src/engine/session.js';
import { config, setup, stubModel, use } from '../support/helpers.js';

describe('tool control', () => {
  it('persists what is disabled across restarts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'px-'));
    const path = join(dir, 'off.json');
    await new ToolControl(path).set('a_b', false);
    expect(new ToolControl(path).isDisabled('a_b')).toBe(true);
    const c = new ToolControl(path);
    await c.set('a_b', true);
    expect(new ToolControl(path).isDisabled('a_b')).toBe(false);
    rmSync(dir, { recursive: true });
  });

  it('an unreadable file leaves everything enabled', () => {
    expect(new ToolControl('/no/existe/off.json').list()).toEqual([]);
  });

  it('the orchestrator does not run a disabled tool even if the model asks for it', async () => {
    const s = setup();
    const control = new ToolControl(null);
    s.registry.setControl(control);
    await control.set('myraypa_listar_proyectos', false);
    const model = stubModel([use('myraypa_listar_proyectos', {})], [{ type: 'text', text: 'Vale.' }]);
    const orch = new Orchestrator({ model, registry: s.registry, audit: s.audit, config, systemPrompt: 'test' });
    const session = new Session('sesion-de-prueba-1', 'alex');
    session.groups = ['base', 'tickets', 'agentes', 'google'];
    await orch.handleUserText(session, { text: 'lista los proyectos', requestId: 'r1' }, () => {});
    expect(s.audit.of('tool_call').at(-1)).toMatchObject({ ok: false, error: 'herramienta desactivada' });
  });

  it('an action pending confirmation does not run if the tool is turned off before confirming', async () => {
    const s = setup();
    const control = new ToolControl(null);
    s.registry.setControl(control);
    const model = stubModel([use('myraypa_actualizar_ticket', { ticketId: '214', prioridad: 'alta' })], [{ type: 'text', text: 'Vale.' }]);
    const orch = new Orchestrator({ model, registry: s.registry, audit: s.audit, config, systemPrompt: 'test' });
    const session = new Session('sesion-de-prueba-1', 'alex');
    session.groups = ['base', 'tickets', 'agentes', 'google'];
    const out = [];
    await orch.handleUserText(session, { text: 'sube el 214 a alta', requestId: 'r1' }, (m) => out.push(m));
    const req = out.find((m) => m.type === 'confirm_request');
    const antes = (await s.myraypa.getTicket('214')).prioridad;
    await control.set('myraypa_actualizar_ticket', false);
    await orch.handleConfirm(session, { actionId: req.actionId, accepted: true }, (m) => out.push(m));
    expect((await s.myraypa.getTicket('214')).prioridad).toBe(antes);
  });
});
