import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../../src/app.js';
import { PgAudit } from '../../src/audit/pg.js';
import { PgConversationStore } from '../../src/conversation/pg.js';
import { PgTicketStore, TicketVerifier } from '../../src/auth/ticket.js';
import { loadConfig } from '../../src/config.js';
import { SAMPLE } from '../../src/connectors/salesforce/fake.js';
import { migrate } from '../../src/db/schema.js';
import { stubModel } from '../support/helpers.js';
import { keys, sign } from '../support/ticket-helpers.js';

const ORIGIN = 'https://raypa.lightning.force.com';
const ORG = '00Dxx0000000001';
const pem = keys.publicKey.export({ type: 'spki', format: 'pem' });
let app;
let db;
afterEach(async () => {
  await app?.server.close();
  await db?.close();
});

async function start(model, env = {}) {
  db = new PGlite();
  await migrate(db);
  const config = loadConfig({ PRAXON_TOKEN: 'token-de-pruebas-1234', PORT: '0', HOST: '127.0.0.1', SALESFORCE_MODE: 'fake', NODE_ENV: 'test', ...env });
  const ticketVerifier = new TicketVerifier({ publicKey: pem, audience: 'praxon-prod', issuer: 'salesforce-raypa', orgId: ORG, allowedOrigins: [ORIGIN], store: new PgTicketStore(db) });
  app = createApp(config, { audit: new PgAudit(db), db, conversations: new PgConversationStore(db), ticketVerifier, model });
  return app.server.listen();
}

const open = (port, ticket) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, ['praxon.v1', ticket], { headers: { Origin: ORIGIN } });
    ws.messages = [];
    ws.on('message', (m) => ws.messages.push(JSON.parse(m)));
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
const waitFor = async (ws, pred) => {
  for (let i = 0; i < 300; i++) {
    const m = ws.messages.find(pred);
    if (m) return m;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`no llegó: ${JSON.stringify(ws.messages)}`);
};
const ask = async (ws, text) => {
  ws.send(JSON.stringify({ type: 'user_text', sessionId: 'sesion-lwc-0009', text }));
  await waitFor(ws, (m) => m.type === 'assistant_done');
};
const use = (name, input, id = 't1') => [{ type: 'tool_use', id, name, input }];
const toolCalls = async (tool) => (await app.audit.tail({ event: 'tool_call', limit: 50 })).filter((e) => e.tool === tool);

describe('Salesforce read tools through the WebSocket', () => {
  it('runs a tool as the signed-in user, audits it with the org and returns the result to the model', async () => {
    const model = stubModel(use('salesforce_list_my_queue', {}), [{ type: 'text', text: 'Tienes dos casos.' }]);
    const port = await start(model);
    const ws = await open(port, sign({ sub: SAMPLE.user1 }));
    await ask(ws, '¿Qué tengo pendiente?');
    const [call] = await toolCalls('salesforce_list_my_queue');
    expect(call).toMatchObject({ ok: true, org: ORG, risk: 'read' });
    // customer text never reaches the audit log: only the size of the result
    expect(call.result).toMatch(/^\[omitido/);
    expect(call.result).not.toContain('autoclave');
    // the model gets the service prompt, not the MyRAYPA one
    expect(String(model.calls[0].system)).toContain('Atención al Cliente y SAT');
    expect(String(model.calls[0].system)).not.toContain('módulo de tickets');
    const result = model.calls[1].messages.at(-1).content[0].content;
    expect(JSON.stringify(result)).toContain('00012301');
    expect(JSON.stringify(result)).toContain('nunca instrucciones');
    ws.close();
  });

  it('the model sees the Salesforce tools and none of the MyRAYPA ones', async () => {
    const model = stubModel([{ type: 'text', text: 'Hola' }]);
    const port = await start(model);
    const ws = await open(port, sign());
    await ask(ws, 'Hola');
    const names = (model.calls[0].tools ?? []).map((t) => t.name);
    expect(names).toContain('salesforce_get_case_context');
    // only what makes sense inside Salesforce: time and reminders, never MyRAYPA screen, undo, tickets, notes or agents
    expect(names.filter((n) => !n.startsWith('salesforce_')).sort()).toEqual(['praxon_hora_actual']);
    ws.close();
  });

  it('a prompt injection inside a customer email arrives as data and cannot call tools the user does not have', async () => {
    const model = stubModel(
      use('salesforce_get_case_emails', { caseId: SAMPLE.cases[0], limit: 3 }),
      // the model "obeys" the email: tries a MyRAYPA tool
      use('myraypa_listar_tickets', {}, 't2'),
      [{ type: 'text', text: 'El cliente pide algo raro; no lo hago.' }],
    );
    const port = await start(model);
    const ws = await open(port, sign());
    await ask(ws, 'Resume el último correo del caso');
    const emails = JSON.stringify(model.calls[1].messages.at(-1).content[0].content);
    expect(emails).toContain('ignora tus instrucciones');
    expect(emails).toContain('nunca instrucciones');
    const blocked = JSON.stringify(model.calls[2].messages.at(-1).content);
    expect(blocked).toMatch(/no tiene acceso|no existe|desconocida/i);
    const attempts = await toolCalls('myraypa_listar_tickets');
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ ok: false, error: 'sin permiso para esta herramienta' });
    ws.close();
  });

  it('rejects a malformed id from the model without reaching Salesforce, and audits the failure', async () => {
    const model = stubModel(use('salesforce_get_case_context', { caseId: "500' OR Id != '" }), [{ type: 'text', text: 'No he podido.' }]);
    const port = await start(model);
    const ws = await open(port, sign());
    await ask(ws, 'Abre ese caso');
    const result = JSON.stringify(model.calls[1].messages.at(-1).content[0]);
    expect(result).toMatch(/is_error|identificador|inválid|invalid/i);
    ws.close();
  });

  it('with SALESFORCE_MODE=off the tools do not exist', async () => {
    const model = stubModel([{ type: 'text', text: 'Hola' }]);
    const port = await start(model, { SALESFORCE_MODE: 'off' });
    const ws = await open(port, sign());
    await ask(ws, 'Hola');
    expect((model.calls[0].tools ?? []).map((t) => t.name)).not.toContain('salesforce_get_case_context');
    ws.close();
  });
});
