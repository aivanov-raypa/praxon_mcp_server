import { describe, expect, it } from 'vitest';
import { AgentService, branchOf, breveResumen, notaParaTicket } from '../../src/agents/service.js';
import { FakeGithubReader } from '../../src/integrations/github-read.js';
import { FakeGithubMerger, HttpGithubMerger } from '../../src/integrations/github-merge.js';
import { MemoryAudit } from '../../src/audit/log.js';
import { FakeMyraypa } from '../../src/connectors/myraypa/fake.js';
import { FakeGithub } from '../../src/integrations/github.js';

const REPO = 'ejemplo/raypa-platform';
const SHA = 'a'.repeat(40);
const config = { GITHUB_WORKFLOW_FILE: 'praxon-agent.yml', AGENTS_QUEUE_TIMEOUT_MINUTES: 10, AGENTS_WATCH_SECONDS: 60 };
const OK = { total: 2, ok: 2, fallando: 0, pendientes: 0, items: [] };

async function build({ workflowRuns = [], pullRequests = [], merger = new FakeGithubMerger(), clock = Date.now(), dispatcher = new FakeGithub(), pause = null } = {}) {
  const myraypa = new FakeMyraypa();
  const run = await myraypa.createAgentRun({ ticketId: '215', tipo: 'mejora' }, 'test');
  const reader = new FakeGithubReader({ [REPO]: { workflowRuns, pullRequests } });
  const audit = new MemoryAudit();
  let changed = 0;
  const svc = new AgentService({ myraypa, reader, merger, dispatcher, audit, config, pause, now: () => clock, onChange: () => changed++ });
  const state = () => myraypa.runs[0];
  return { myraypa, reader, merger, dispatcher, audit, svc, run, state, changed: () => changed, setClock: (t) => { clock = t; } };
}
const wf = (run, extra = {}) => ({ id: '777', titulo: `praxon ticket=${run.ticketId} run=${run.runId}`, estado: 'in_progress', resultado: null, url: 'https://gh/run/777', ...extra });
const pr = (run, extra = {}) => ({ numero: 12, titulo: 'Exportar PDF', estado: 'abierto', rama: branchOf(run), sha: SHA, checks: OK, files: [{ ruta: 'a.js', estado: 'modified', adiciones: 3, borrados: 1, parche: '@@' }], ...extra });

describe('agent tracking', () => {
  it('queued -> running when the workflow starts, and stores the run id', async () => {
    const b = await build({ workflowRuns: [wf({ ticketId: '215', runId: 'run-1' })] });
    await b.svc.tick();
    expect(b.state().estado).toBe('en_curso');
    expect(b.state().githubRunId).toBe('777');
    expect(b.changed()).toBe(1);
  });

  it('with an open PR it moves to pending review with branch and link', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r)] });
    await b.svc.tick();
    expect(b.state().estado).toBe('pendiente_revision');
    expect(b.state().rama).toBe('praxon/ticket-215-run-1');
    expect(b.state().pullRequest).toContain('/pull/12');
  });

  it('merged PR -> completed; closed PR -> failed', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const merged = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, { estado: 'fusionado' })] });
    await merged.svc.tick();
    expect(merged.state().estado).toBe('completado');
    const closed = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, { estado: 'cerrado' })] });
    await closed.svc.tick();
    expect(closed.state().estado).toBe('fallido');
  });

  it('workflow finished without a PR: failure -> failed, success -> blocked with the question', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const fail = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'failure' })] });
    await fail.svc.tick();
    expect(fail.state().estado).toBe('fallido');
    const blocked = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })] });
    await blocked.svc.tick();
    expect(blocked.state().estado).toBe('bloqueado');
    expect(blocked.state().bloqueo).toMatch(/más información/);
  });

  it('if GitHub does not start the workflow in time, the agent is marked failed', async () => {
    const b = await build({ clock: Date.now() + 11 * 60_000 });
    await b.svc.tick();
    expect(b.state().estado).toBe('fallido');
    const fresh = await build();
    await fresh.svc.tick();
    expect(fresh.state().estado).toBe('en_cola');
  });
});

describe('review and merge', () => {
  const ready = async (extra) => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, extra)] });
    await b.svc.tick();
    return b;
  };

  it('list returns the PR with checks and flags whether it is mergeable', async () => {
    const b = await ready();
    const [item] = await b.svc.list();
    expect(item).toMatchObject({ runId: 'run-1', estado: 'pendiente_revision', ticket: expect.any(String), fusionable: true });
    expect(item.pr).toMatchObject({ numero: 12, sha: SHA });
    const failing = await ready({ checks: { total: 2, ok: 1, fallando: 1, pendientes: 0, items: [] } });
    expect((await failing.svc.list())[0]).toMatchObject({ fusionable: false, motivo: 'Hay checks fallando.' });
  });

  it('diff returns the changed files', async () => {
    const b = await ready();
    const d = await b.svc.diff('run-1');
    expect(d.archivos[0].ruta).toBe('a.js');
  });

  it('merges with the reviewed SHA and the typed number, and records it in the audit log', async () => {
    const b = await ready();
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r.ok).toBe(true);
    expect(b.merger.merged).toEqual([expect.objectContaining({ repo: REPO, number: 12, sha: SHA })]);
    expect(b.state().estado).toBe('completado');
    expect(b.audit.events.at(-1)).toMatchObject({ event: 'agent_merge', ok: true, user: 'alex', pr: 12 });
  });

  it('rejects if the branch changed, if the number does not match or if checks fail', async () => {
    const b = await ready();
    expect((await b.svc.merge({ runId: 'run-1', sha: 'b'.repeat(40), numero: 12, user: 'alex' })).error).toMatch(/ha cambiado/);
    expect((await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 13, user: 'alex' })).error).toMatch(/no coincide/);
    expect(b.merger.merged).toHaveLength(0);
    const bad = await ready({ checks: { total: 1, ok: 0, fallando: 1, pendientes: 0, items: [] } });
    expect((await bad.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' })).error).toBe('Hay checks fallando.');
    expect(bad.merger.merged).toHaveLength(0);
  });

  it('cannot merge without a merge token', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ merger: null, workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r)] });
    await b.svc.tick();
    expect((await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' })).ok).toBe(false);
  });

  it('an agent that is not pending review cannot be merged', async () => {
    const b = await build();
    expect((await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' })).error).toMatch(/pendiente de revisión/);
  });
});

describe('comment after merging', () => {
  const merged = async (extra = {}) => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, { adiciones: 20, borrados: 5, resumen: 'Ticket MyRAYPA: 215\nRun de Praxon: run-1\n\nSe ha añadido la exportación a PDF de los certificados. Falta probarlo con certificados grandes.\n\nGenerado por el agente de Praxon. Requiere revisión humana antes de fusionar.', ...extra })] });
    await b.svc.tick();
    return b;
  };

  it('without a ticket note, leaves a short comment with the PR and the summary, no technical figures', async () => {
    const b = await merged();
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r).toMatchObject({ ok: true, comentado: true });
    const c = b.myraypa.tickets.find((t) => t.id === '215').comentarios.at(-1);
    expect(c.texto).toContain('PR #12');
    expect(c.texto).not.toContain('+20');
    expect(c.texto).toContain('exportación a PDF');
    expect(c.texto).not.toContain('Run de Praxon');
    expect(c.texto).not.toContain('Generado por');
    expect(c.texto.length).toBeLessThanOrEqual(480);
    expect(c.origin).toMatchObject({ type: 'voice-assistant', user: 'alex' });
    expect(b.audit.of('agent_merge')[0]).toMatchObject({ ok: true, comentado: true });
  });

  it('with a ticket note, comments in functional language: what changes, how to test it and limitations', async () => {
    const nota = 'Qué cambia:\nAhora se puede descargar el certificado en PDF desde su ficha.\n\nCómo probarlo:\n1. Abre un certificado.\n2. Pulsa Descargar PDF.\n\nLimitaciones / fuera de alcance:\nNo incluye certificados de más de 50 páginas.';
    const resumen = `Ticket MyRAYPA: 215\nRun de Praxon: run-1\n\n## Nota para el ticket\n${nota}\n\n## Detalle técnico\nSe añade el servicio pdf.js y se toca certificados.controller.js.\n\nGenerado por el agente de Praxon. Requiere revisión humana antes de fusionar.`;
    const r0 = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r0, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r0, { resumen })] });
    await b.svc.tick();
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r).toMatchObject({ ok: true, comentado: true });
    const t = b.myraypa.tickets.find((x) => x.id === '215').comentarios.at(-1).texto;
    expect(t).toContain('Qué cambia:');
    expect(t).toContain('Cómo probarlo:');
    expect(t).toContain('Limitaciones / fuera de alcance:');
    expect(t).toContain('Referencia: PR #12.');
    expect(t).not.toContain('pdf.js');
    expect(t).not.toContain('controller');
    expect(t).not.toContain('Run de Praxon');
  });

  it('if the comment fails, the merge is still successful', async () => {
    const b = await merged();
    b.myraypa.commentTicket = async () => { throw new Error('MyRAYPA no responde'); };
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r).toMatchObject({ ok: true, comentado: false });
    expect(b.state().estado).toBe('completado');
  });

  it('notaParaTicket: extracts only the section, without Markdown formatting, and returns empty if it does not exist', () => {
    const md = '## Nota para el ticket\n**Qué cambia:** el botón\n\n- paso `uno`\n\n## Detalle técnico\nfichero.js';
    expect(notaParaTicket(md)).toBe('Qué cambia: el botón\n\n- paso uno');
    expect(notaParaTicket('Solo un resumen')).toBe('');
    expect(notaParaTicket(`## Nota para el ticket\n${'Línea larga.\n'.repeat(400)}`, 200).length).toBeLessThanOrEqual(201);
  });

  it('truncates the summary without exceeding the maximum length', () => {
    const largo = `${'Cambio importante en el módulo. '.repeat(30)}`;
    expect(breveResumen(largo, 120).length).toBeLessThanOrEqual(121);
    expect(breveResumen('')).toBe('');
  });
});

describe('history', () => {
  it('lists finished agents and not open ones, from newest to oldest', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r)] });
    await b.svc.tick();
    expect(await b.svc.history()).toEqual([]);
    await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    const otro = await b.myraypa.createAgentRun({ ticketId: '216', tipo: 'error' }, 'test');
    await b.myraypa.patchAgentRun(otro.runId, { estado: 'en_curso' });
    await b.myraypa.patchAgentRun(otro.runId, { estado: 'fallido', pregunta: 'El agente ha terminado con error.' });
    const h = await b.svc.history();
    expect(h.map((x) => x.runId)).toEqual([otro.runId, 'run-1']);
    expect(h[0]).toMatchObject({ estado: 'fallido', motivo: 'El agente ha terminado con error.' });
    expect(h[1]).toMatchObject({ estado: 'completado', motivo: null, ticket: expect.any(String) });
  });

  it('the diff of a merged agent is still available, but it cannot be merged again', async () => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r)] });
    await b.svc.tick();
    await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    const d = await b.svc.diff('run-1');
    expect(d).toMatchObject({ estado: 'completado' });
    expect(d.archivos[0].ruta).toBe('a.js');
    const again = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(again.ok).toBe(false);
  });
});

describe('requesting changes on a pull request', () => {
  const R = { ticketId: '215', runId: 'run-1' };
  const FEEDBACK = 'Usa el componente Button existente y añade un test del caso vacío';
  const ready = async (opts = {}) => {
    const b = await build({ workflowRuns: [wf(R, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(R, { base: 'main' })], ...opts });
    await b.svc.tick();
    return b;
  };

  it('relaunches the agent on the same branch with the comment and records it in the audit log', async () => {
    const b = await ready();
    const r = await b.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK, user: 'alex' });
    expect(r).toEqual({ ok: true });
    expect(b.state().estado).toBe('en_curso');
    expect(b.state().bloqueo).toMatch(/^Aplicando los cambios pedidos \[tras ejecución 777\]/);
    expect(b.dispatcher.dispatched).toHaveLength(1);
    expect(b.dispatcher.dispatched[0]).toMatchObject({ repo: REPO, ref: 'main', runId: 'run-1', prBranch: 'praxon/ticket-215-run-1', feedback: FEEDBACK });
    expect(b.audit.of('agent_request_changes')[0]).toMatchObject({ ok: true, user: 'alex', pr: 12, comentario: FEEDBACK });
    expect(b.changed()).toBeGreaterThan(1);
  });

  it('rejects empty or huge comments, non-pending PR, closed PR and server without a launcher', async () => {
    const b = await ready();
    expect((await b.svc.requestChanges({ runId: 'run-1', feedback: 'corto' })).error).toMatch(/con algo más de detalle/);
    expect((await b.svc.requestChanges({ runId: 'run-1', feedback: 'x'.repeat(1501) })).error).toMatch(/demasiado largo/);
    expect(b.dispatcher.dispatched).toHaveLength(0);
    const closed = await ready({ pullRequests: [pr(R, { estado: 'cerrado' })] });
    expect((await closed.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK })).ok).toBe(false);
    const queued = await build();
    expect((await queued.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK })).error).toMatch(/pendiente de revisión/);
    const sin = await ready({ dispatcher: null });
    expect((await sin.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK })).error).toMatch(/no está disponible/);
  });

  it('if GitHub does not launch the workflow, the PR goes back to pending review', async () => {
    const b = await ready();
    b.dispatcher.failNext = true;
    const r = await b.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/No he podido lanzar el agente/);
    expect(b.state().estado).toBe('pendiente_revision');
    expect(b.state().bloqueo).toBeNull();
  });

  const iterando = async () => {
    const runs = [wf(R, { estado: 'completed', resultado: 'success' })];
    const b = await build({ workflowRuns: runs, pullRequests: [pr(R, { base: 'main' })] });
    await b.svc.tick();
    await b.svc.requestChanges({ runId: 'run-1', feedback: FEEDBACK });
    return { ...b, runs };
  };

  it('tracking: stays running while only the previous run is visible or the new one has not finished', async () => {
    const b = await iterando();
    await b.svc.tick(); // only the previous run is visible, already finished: it does not go back to pending review
    expect(b.state().estado).toBe('en_curso');
    b.runs.unshift(wf(R, { id: '888', estado: 'in_progress' }));
    await b.svc.tick();
    expect(b.state().estado).toBe('en_curso');
  });

  it('tracking: when the new run finishes it goes back to pending review, to review again', async () => {
    const b = await iterando();
    b.runs.unshift(wf(R, { id: '888', estado: 'completed', resultado: 'success' }));
    await b.svc.tick();
    expect(b.state()).toMatchObject({ estado: 'pendiente_revision', githubRunId: '888', bloqueo: null });
    await b.svc.tick();
    expect(b.state().estado).toBe('pendiente_revision');
  });

  it('tracking: if the new run fails, the PR stays as it was and a notice is given', async () => {
    const b = await iterando();
    b.runs.unshift(wf(R, { id: '888', estado: 'completed', resultado: 'failure' }));
    await b.svc.tick();
    expect(b.state().estado).toBe('pendiente_revision');
    expect(b.state().bloqueo).toMatch(/terminaron con error \(failure\).*sigue como estaba/);
  });

  it('tracking: if GitHub does not start the run in time, it goes back to pending review', async () => {
    const b = await iterando();
    b.state().actualizado = new Date(Date.now() - 11 * 60_000).toISOString();
    b.setClock(Date.now());
    await b.svc.tick();
    expect(b.state().estado).toBe('pendiente_revision');
    expect(b.state().bloqueo).toMatch(/no ha iniciado/);
  });
});

describe('ticket completed on merge', () => {
  const ready = async (prExtra = {}) => {
    const r = { ticketId: '215', runId: 'run-1' };
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, prExtra)] });
    await b.svc.tick();
    return b;
  };
  const ticket = (b) => b.myraypa.tickets.find((t) => t.id === '215');

  it('merging from the app moves the ticket to Completado and marks it as finished', async () => {
    const b = await ready();
    expect(ticket(b).completado).toBe(false);
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r.ticketCompletado).toBe(true);
    expect(ticket(b).estadoId).toBe('done');
    expect(ticket(b).completado).toBe(true);
    expect(b.audit.events.some((e) => e.event === 'agent_ticket_completed' && e.ok)).toBe(true);
  });

  it('PR merged outside the app (detected on tick) also completes the ticket', async () => {
    const b = await ready({ estado: 'fusionado' });
    expect(b.state().estado).toBe('completado');
    expect(ticket(b).estadoId).toBe('done');
    expect(ticket(b).completado).toBe(true);
  });

  it('an already completed ticket is not touched again', async () => {
    const b = await ready();
    await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    const llamadas = [];
    const orig = b.myraypa.updateTicket.bind(b.myraypa);
    b.myraypa.updateTicket = async (...a) => { llamadas.push(a); return orig(...a); };
    await b.svc.tick();
    expect(llamadas).toHaveLength(0);
  });

  it('if MyRAYPA fails on completion, the merge is still successful', async () => {
    const b = await ready();
    b.myraypa.updateTicket = async () => { throw new Error('caído'); };
    const r = await b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });
    expect(r.ok).toBe(true);
    expect(r.ticketCompletado).toBe(false);
    expect(b.state().estado).toBe('completado');
    expect(b.audit.events.some((e) => e.event === 'agent_ticket_completed' && e.ok === false)).toBe(true);
  });
});


describe('merge target branch', () => {
  const R = { ticketId: '215', runId: 'run-1' };
  const ready = async (prExtra = {}, cfg = {}) => {
    const b = await build({ workflowRuns: [wf(R, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(R, prExtra)] });
    Object.assign(config, cfg);
    await b.svc.tick();
    return b;
  };
  const sinBases = () => { delete config.MERGE_ALLOWED_BASES; };
  const pedir = (b) => b.svc.merge({ runId: 'run-1', sha: SHA, numero: 12, user: 'alex' });

  it('by default it only merges into develop: a PR against main is not mergeable and GitHub is not called', async () => {
    sinBases();
    const b = await ready({ base: 'main' });
    const [item] = await b.svc.list();
    expect(item).toMatchObject({ fusionable: false });
    expect(item.motivo).toMatch(/«main».*solo fusiona en: develop/);
    const r = await pedir(b);
    expect(r.ok).toBe(false);
    expect(b.merger.merged).toHaveLength(0);
    expect(b.audit.events.at(-1)).toMatchObject({ event: 'agent_merge', ok: false });
    expect(b.state().estado).toBe('pendiente_revision');
  });

  it('a PR against develop is merged', async () => {
    sinBases();
    const b = await ready({ base: 'develop' });
    expect((await pedir(b)).ok).toBe(true);
    expect(b.merger.merged[0]).toMatchObject({ allowedBases: ['develop'] });
  });

  it('if the target branch is unknown it is not merged (fails closed)', async () => {
    sinBases();
    const b = await ready({ base: undefined });
    expect((await pedir(b)).ok).toBe(false);
    expect(b.merger.merged).toHaveLength(0);
  });

  it('the configured list accepts several branches and "*" removes the restriction', async () => {
    const dos = await ready({ base: 'staging' }, { MERGE_ALLOWED_BASES: ['develop', 'staging'] });
    expect((await pedir(dos)).ok).toBe(true);
    const todas = await ready({ base: 'main' }, { MERGE_ALLOWED_BASES: ['*'] });
    expect((await pedir(todas)).ok).toBe(true);
    sinBases();
  });

  it('if the target branch changes to main right before merging, the merger rejects it', async () => {
    sinBases();
    const b = await ready({ base: 'develop' });
    b.merger.base = 'main';
    const r = await pedir(b);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/«main»/);
    expect(b.merger.merged).toHaveLength(0);
  });
});

describe('HttpGithubMerger: target branch check', () => {
  const SHA40 = 'c'.repeat(40);
  const montar = (baseActual) => {
    const llamadas = [];
    const fetchImpl = async (url, opts = {}) => {
      llamadas.push(`${opts.method ?? 'GET'} ${String(url).replace('https://api.github.com', '')}`);
      if (!opts.method) return { ok: true, status: 200, json: async () => ({ base: { ref: baseActual } }) };
      return { ok: true, status: 200, json: async () => ({ merged: true, sha: SHA40 }) };
    };
    return { llamadas, merger: new HttpGithubMerger({ token: 't', fetchImpl }) };
  };
  const args = { repo: 'o/r', number: 7, sha: SHA40, titulo: 'x' };

  it('rejects without making the PUT if the PR targets another branch', async () => {
    const { llamadas, merger } = montar('main');
    await expect(merger.mergePull({ ...args, allowedBases: ['develop'] })).rejects.toThrow(/«main»/);
    expect(llamadas).toEqual(['GET /repos/o/r/pulls/7']);
  });

  it('merges if the branch is the allowed one, and with "*" does not query the branch', async () => {
    const ok = montar('develop');
    expect((await ok.merger.mergePull({ ...args, allowedBases: ['develop'] })).fusionado).toBe(true);
    expect(ok.llamadas).toEqual(['GET /repos/o/r/pulls/7', 'PUT /repos/o/r/pulls/7/merge']);
    const todas = montar('main');
    await todas.merger.mergePull({ ...args, allowedBases: ['*'] });
    expect(todas.llamadas).toEqual(['PUT /repos/o/r/pulls/7/merge']);
  });

  it('if it cannot check the branch, it does not merge', async () => {
    const merger = new HttpGithubMerger({ token: 't', fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) }) });
    await expect(merger.mergePull({ ...args, allowedBases: ['develop'] })).rejects.toThrow(/No he podido comprobar la rama destino/);
  });
});

describe('cancelling agents and closing pull requests', () => {
  const r = { ticketId: '215', runId: 'run-1' };
  const enRevision = (extra = {}) => build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, extra)] });

  it('a running agent is cancelled: the GitHub run is stopped and it is no longer open', async () => {
    const b = await build({ workflowRuns: [wf(r)] });
    await b.svc.tick();
    expect(b.state().estado).toBe('en_curso');
    const res = await b.svc.cancel({ runId: 'run-1', user: 'alex' });
    expect(res).toMatchObject({ ok: true, prCerrado: null });
    expect(b.state().estado).toBe('cancelado');
    expect(b.dispatcher.cancelled).toEqual([{ repo: REPO, githubRunId: '777' }]);
    expect(await b.svc.list()).toEqual([]);
    expect(b.audit.of('agent_cancel')[0]).toMatchObject({ ok: true, user: 'alex', estadoAnterior: 'en_curso' });
    expect(b.changed()).toBeGreaterThan(0);
  });

  it('closing the PR: closes it without merging and the agent is cancelled', async () => {
    const b = await enRevision();
    await b.svc.tick();
    expect(b.state().estado).toBe('pendiente_revision');
    const res = await b.svc.cancel({ runId: 'run-1', user: 'alex', numero: 12, cerrarPr: true });
    expect(res).toMatchObject({ ok: true, prCerrado: 12 });
    expect(b.merger.closed).toEqual([{ repo: REPO, number: 12 }]);
    expect(b.merger.merged).toEqual([]);
    expect(b.state().estado).toBe('cancelado');
  });

  it('if the PR number does not match, nothing is closed', async () => {
    const b = await enRevision();
    await b.svc.tick();
    const res = await b.svc.cancel({ runId: 'run-1', user: 'alex', numero: 99, cerrarPr: true });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/no coincide/);
    expect(b.merger.closed).toEqual([]);
    expect(b.state().estado).toBe('pendiente_revision');
  });

  it('without close permission on the server the PR cannot be closed, but the agent can be cancelled', async () => {
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r)], merger: null });
    await b.svc.tick();
    expect(b.svc.canClosePull).toBe(false);
    const no = await b.svc.cancel({ runId: 'run-1', user: 'alex', numero: 12, cerrarPr: true });
    expect(no.error).toMatch(/no está configurado/);
    expect((await b.svc.cancel({ runId: 'run-1', user: 'alex' })).ok).toBe(true);
  });

  it('an agent that already finished cannot be cancelled, nor can one on pause', async () => {
    const hecho = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, { estado: 'fusionado' })] });
    await hecho.svc.tick();
    expect((await hecho.svc.cancel({ runId: 'run-1', user: 'alex' })).error).toMatch(/ya no está abierto/);
    const pausado = await build({ workflowRuns: [wf(r)], pause: { active: true, message: () => 'Praxon está en pausa.' } });
    expect((await pausado.svc.cancel({ runId: 'run-1', user: 'alex' })).error).toMatch(/pausa/);
  });

  it('if the PR was already closed on GitHub, cancels the agent without trying to close it again', async () => {
    const b = await build({ workflowRuns: [wf(r, { estado: 'completed', resultado: 'success' })], pullRequests: [pr(r, { estado: 'cerrado' })] });
    b.myraypa.runs[0].estado = 'pendiente_revision';
    const res = await b.svc.cancel({ runId: 'run-1', user: 'alex', numero: 12, cerrarPr: true });
    expect(res).toMatchObject({ ok: true, prCerrado: null });
    expect(b.merger.closed).toEqual([]);
  });

  it('HttpGithubMerger.closePull: PATCH state=closed and clear errors', async () => {
    const llamadas = [];
    const ok = new HttpGithubMerger({ token: 't', fetchImpl: async (url, opts) => { llamadas.push({ url, ...opts }); return { ok: true, status: 200, json: async () => ({}) }; } });
    expect(await ok.closePull({ repo: 'o/r', number: 7 })).toEqual({ cerrado: true });
    expect(llamadas[0].method).toBe('PATCH');
    expect(llamadas[0].url).toBe('https://api.github.com/repos/o/r/pulls/7');
    expect(JSON.parse(llamadas[0].body)).toEqual({ state: 'closed' });
    const sinPermiso = new HttpGithubMerger({ token: 't', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({}) }) });
    await expect(sinPermiso.closePull({ repo: 'o/r', number: 7 })).rejects.toThrow(/no tiene permiso/);
    await expect(ok.closePull({ repo: 'malo', number: 7 })).rejects.toThrow(/no válidos/);
  });
});
