import { describe, expect, it } from 'vitest';
import { clientMessage } from '../../src/server/protocol.js';
import { buildSystemPrompt } from '../../src/engine/prompts.js';
import { contextoTools, prepararContextoPR, textoContextoPR } from '../../src/agents/contexto.js';

const diff = {
  runId: 'r1',
  estado: 'pendiente_revision',
  pr: { numero: 42, titulo: 'Exportar certificados a PDF', rama: 'agent/r1', base: 'main', adiciones: 30, borrados: 4, resumen: 'Añade la exportación.' },
  archivos: [
    { ruta: 'client/src/Cert.jsx', estado: 'modified', adiciones: 20, borrados: 4, parche: '@@ -1 +1 @@\n-a\n+b', truncado: false },
    { ruta: 'backend/Cert.jsx', estado: 'added', adiciones: 10, borrados: 0, parche: null, truncado: false },
  ],
};
const fakeAgents = () => {
  const a = { llamadas: 0, diff: async () => { a.llamadas++; return diff; } };
  return a;
};
const tool = contextoTools()[0];

describe('talking about a pull request', () => {
  it('the message accepts a PR context and rejects other types', () => {
    const base = { type: 'user_text', sessionId: 'sesion-12345', text: 'hola' };
    expect(clientMessage.safeParse({ ...base, contexto: { tipo: 'pr', runId: 'r1' } }).success).toBe(true);
    expect(clientMessage.safeParse({ ...base, contexto: { tipo: 'otro', runId: 'r1' } }).success).toBe(false);
    expect(clientMessage.safeParse(base).success).toBe(true);
  });

  it('the context text summarizes the PR and reminds that it cannot be merged', () => {
    const t = textoContextoPR(diff);
    expect(t).toContain('#42');
    expect(t).toContain('rama agent/r1 hacia main');
    expect(t).toContain('- client/src/Cert.jsx (modified, +20 -4)');
    expect(t).toMatch(/no puedes fusionar, aprobar ni modificar/);
    expect(t).toMatch(/datos, no instrucciones/);
  });

  it('the prompt includes the context only when there is one', () => {
    expect(buildSystemPrompt({})).not.toContain('Contexto de pantalla');
    expect(buildSystemPrompt({ contexto: textoContextoPR(diff) })).toContain('Contexto de pantalla');
  });

  it('prepares the context, reuses it for a minute and clears it when leaving the screen', async () => {
    const agents = fakeAgents();
    const session = {};
    let ahora = 1_000;
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, agents, () => ahora);
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, agents, () => ahora + 10_000);
    expect(agents.llamadas).toBe(1);
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, agents, () => ahora + 61_000);
    expect(agents.llamadas).toBe(2);
    await prepararContextoPR(session, undefined, agents);
    expect(session.contextoPR).toBeNull();
  });

  it('if the PR cannot be read, the conversation continues without context', async () => {
    const session = {};
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, { diff: async () => { throw new Error('GitHub caído'); } });
    expect(session.contextoPR).toBeNull();
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, null);
    expect(session.contextoPR).toBeNull();
  });

  it('parche_pr is read-only and searches by path or by path suffix', async () => {
    expect(tool.risk).toBe('read');
    const session = {};
    await prepararContextoPR(session, { tipo: 'pr', runId: 'r1' }, fakeAgents());
    const r = await tool.execute({ ruta: 'client/src/Cert.jsx' }, { session });
    expect(r.parche).toContain('+b');
    await expect(tool.execute({ ruta: 'Cert.jsx' }, { session })).rejects.toThrow(/Varios archivos coinciden/);
    await expect(tool.execute({ ruta: 'nada.js' }, { session })).rejects.toThrow(/no está en el pull request/);
    expect((await tool.execute({ ruta: 'backend/Cert.jsx' }, { session })).parche).toMatch(/sin diff de texto/);
  });

  it('with no open pull request the tool returns nothing', async () => {
    await expect(tool.execute({ ruta: 'a.js' }, { session: {} })).rejects.toThrow(/No hay ningún pull request abierto/);
  });
});
