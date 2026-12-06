/**
 * Lifecycle of the development agents, as seen from Praxon.
 * - tick(): polls GitHub (workflow run, pull request) and reflects progress in the MyRAYPA AgentRun.
 *   It polls because MyRAYPA and Praxon are on the internal network and the workflow cannot notify them.
 * - list()/diff(): what the app shows on the Agents screen (always live from GitHub).
 * - merge(): PR merge tied to the reviewed SHA and to the user typing the PR number. Only called from the app
 *   (agent_merge message): it is not a model tool, so it cannot be done by voice or by conversation.
 */
import { baseNoPermitida } from '../integrations/github-merge.js';

/** A project's "done" column: the one with id done or named completado/finalizado/hecho/terminado. */
const COLUMNA_FINAL = /complet|finaliz|hecho|terminad|done/i;

export const branchOf = (run) => `praxon/ticket-${run.ticketId}-${run.runId}`;

const ABIERTOS = ['en_cola', 'en_curso', 'bloqueado', 'pendiente_revision'];
const HISTORICOS = ['completado', 'fallido'];
/** Agent summary without the lines the workflow adds, on a single line and trimmed at a sentence boundary. */
export function breveResumen(texto, max = 260) {
  const limpio = String(texto ?? '')
    .split('\n')
    .filter((l) => !/^(Ticket MyRAYPA:|Run de Praxon:|Generado por el agente de Praxon)/.test(l))
    .join(' ')
    .replace(/[#*`>_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (limpio.length <= max) return limpio;
  const corte = limpio.slice(0, max);
  const punto = corte.lastIndexOf('. ');
  return punto > max * 0.5 ? corte.slice(0, punto + 1) : `${corte.slice(0, corte.lastIndexOf(' ') > 0 ? corte.lastIndexOf(' ') : max)}…`;
}

/**
 * Functional text for the ticket: the "Nota para el ticket" section of the PR description (written by the agent in business
 * language: what changes, how to test it and limitations). Runs up to the next heading. Plain text: MyRAYPA comments
 * are stored line by line, so Markdown formatting is stripped. Returns '' if the PR doesn't include it.
 */
export function notaParaTicket(texto, max = 3000) {
  const lineas = String(texto ?? '').replace(/\r/g, '').split('\n');
  const inicio = lineas.findIndex((l) => /^#{1,6}\s*nota para el ticket\s*:?\s*$/i.test(l.trim()));
  if (inicio < 0) return '';
  const cuerpo = [];
  for (const l of lineas.slice(inicio + 1)) {
    const t = l.trim();
    if (/^#{1,6}\s/.test(t) || /^Generado por el agente de Praxon/.test(t)) break;
    cuerpo.push(l.trimEnd());
  }
  const limpio = cuerpo.join('\n').replace(/[*`_>]/g, '').replace(/\n{3,}/g, '\n\n').trim();
  if (limpio.length <= max) return limpio;
  const corte = limpio.slice(0, max);
  const salto = corte.lastIndexOf('\n');
  return `${(salto > max * 0.5 ? corte.slice(0, salto) : corte).trimEnd()}…`;
}

/** Marker in a run's `pregunta` indicating it is iterating on an existing PR; stores the previous workflow's id. */
const ITERANDO = 'Aplicando los cambios pedidos';
const marcaIteracion = (anterior) => `${ITERANDO} [tras ejecución ${anterior ?? 'ninguna'}]`;
const iteracionDe = (run) => {
  const m = new RegExp(`^${ITERANDO} \\[tras ejecución (\\S+)\\]`).exec(run.bloqueo ?? '');
  return m ? { anterior: m[1] === 'ninguna' ? null : m[1] } : null;
};

const prNumero = (url) => Number(/\/pull\/(\d+)/.exec(url ?? '')?.[1]) || null;

export class AgentError extends Error {}

export class AgentService {
  #myraypa;
  #reader;
  #merger;
  #dispatcher;
  #audit;
  #config;
  #now;
  #timer = null;
  #busy = false;
  #onChange;

  #pause;

  constructor({ myraypa, reader, merger = null, dispatcher = null, audit, config, now = Date.now, onChange = () => {}, pause = null }) {
    this.#pause = pause;
    this.#dispatcher = dispatcher;
    this.#myraypa = myraypa;
    this.#reader = reader;
    this.#merger = merger;
    this.#audit = audit;
    this.#config = config;
    this.#now = now;
    this.#onChange = onChange;
  }

  get canMerge() {
    return Boolean(this.#merger);
  }

  get canRequestChanges() {
    return Boolean(this.#dispatcher);
  }

  /** Cancelling an open agent only needs MyRAYPA; also closing its pull request needs the GitHub write token. */
  get canCancel() {
    return true;
  }

  get canClosePull() {
    return typeof this.#merger?.closePull === 'function';
  }

  async #patch(run, cambios) {
    try {
      await this.#myraypa.patchAgentRun(run.runId, cambios);
      Object.assign(run, { estado: cambios.estado ?? run.estado });
      return true;
    } catch (err) {
      console.error('[agentes]', `no se ha podido actualizar ${run.runId}:`, err.message);
      return false;
    }
  }


  /**
   * The pull request has been merged (from the app or directly on GitHub): the ticket moves to the done column and is
   * marked as finished. If the project has no recognizable column, it is only marked as finished. A failure here does not
   * undo the merge: it is left in the audit log.
   */
  async #completarTicket(run, user) {
    const evento = { event: 'agent_ticket_completed', user, runId: run.runId, ticketId: run.ticketId };
    try {
      const tk = await this.#myraypa.getTicket(run.ticketId);
      const proyectos = await this.#myraypa.listProjects();
      const estados = proyectos.find((p) => String(p.id) === String(tk.proyectoId))?.estados ?? [];
      const final = estados.find((e) => e.id === 'done') ?? estados.find((e) => COLUMNA_FINAL.test(e.titulo ?? '') || COLUMNA_FINAL.test(e.id ?? ''));
      const cambios = {};
      if (final && tk.estadoId !== final.id) cambios.estado = final.id;
      if (tk.completado !== true) cambios.completado = true;
      if (Object.keys(cambios).length) {
        await this.#myraypa.updateTicket(run.ticketId, cambios, { type: 'voice-assistant', user, sessionId: `fusion-${run.runId}` });
      }
      await this.#audit.record({ ...evento, ok: true, estado: final?.titulo ?? null, cambios: Object.keys(cambios) });
      return true;
    } catch (err) {
      console.error('[agentes]', `no se ha podido completar el ticket ${run.ticketId}:`, err.message);
      await this.#audit.record({ ...evento, ok: false, error: err.message }).catch(() => {});
      return false;
    }
  }

  /** One follow-up pass. Returns how many agents changed state. */
  async tick() {
    //  While paused nothing is written to MyRAYPA: on resume, the next poll catches up with GitHub.
    if (this.#busy || this.#pause?.active) return { omitido: true };
    this.#busy = true;
    let cambios = 0;
    try {
      const runs = (await this.#myraypa.listAgentRuns({ estados: ABIERTOS })).filter((r) => r.repo);
      const porRepo = new Map();
      for (const run of runs) {
        try {
          if (!porRepo.has(run.repo)) {
            porRepo.set(run.repo, await this.#reader.listWorkflowRuns({ repo: run.repo, workflowFile: this.#config.GITHUB_WORKFLOW_FILE }));
          }
          if (await this.#sync(run, porRepo.get(run.repo))) cambios++;
        } catch (err) {
          console.error('[agentes]', `${run.runId}:`, err.message);
        }
      }
      if (cambios) this.#onChange();
      return { revisados: runs.length, cambios };
    } finally {
      this.#busy = false;
    }
  }

  async #sync(run, workflowRuns) {
    const branch = branchOf(run);
    const wf = workflowRuns.find((w) => new RegExp(`\\brun=${run.runId}$`).test(w.titulo));
    const base = { ...(wf && String(run.githubRunId) !== wf.id ? { githubRunId: wf.id } : {}) };
    const pr = wf || run.estado === 'pendiente_revision' ? await this.#reader.findPull({ repo: run.repo, branch }) : null;

    const it = pr?.estado === 'abierto' && run.estado === 'en_curso' ? iteracionDe(run) : null;
    if (it) return this.#syncIteracion(run, pr, wf, it, base);

    if (pr) {
      if (pr.estado === 'fusionado') {
        const ok = await this.#patch(run, { ...base, estado: 'completado', rama: branch, prUrl: pr.url });
        if (ok) await this.#completarTicket(run, this.#config.PRAXON_USER ?? 'praxon');
        return ok;
      }
      if (pr.estado === 'cerrado') return this.#patch(run, { ...base, estado: 'fallido', rama: branch, prUrl: pr.url, pregunta: 'El pull request se cerró sin fusionar.' });
      if (run.estado !== 'pendiente_revision' || base.githubRunId) {
        return this.#patch(run, { ...base, estado: 'pendiente_revision', rama: branch, prUrl: pr.url, pregunta: null });
      }
      return false;
    }
    if (!wf) {
      const age = this.#now() - Date.parse(run.creado ?? 0);
      if (run.estado === 'en_cola' && age > this.#config.AGENTS_QUEUE_TIMEOUT_MINUTES * 60_000) {
        return this.#patch(run, { estado: 'fallido', pregunta: 'GitHub no ha iniciado el agente. Revisa que el workflow exista en el repositorio y que Actions esté activado.' });
      }
      return false;
    }
    if (wf.estado !== 'completed') {
      if (run.estado !== 'en_curso') return this.#patch(run, { ...base, estado: 'en_curso' });
      return base.githubRunId ? this.#patch(run, base) : false;
    }
    if (run.estado === 'bloqueado') return false;
    if (wf.resultado === 'success') {
      return this.#patch(run, { ...base, estado: 'bloqueado', pregunta: `El agente ha terminado sin pull request: necesita más información. Detalle en ${wf.url}` });
    }
    return this.#patch(run, { ...base, estado: 'fallido', pregunta: `El agente ha terminado con error (${wf.resultado ?? 'desconocido'}). Detalle en ${wf.url}` });
  }

  /**
   * Follow-up of an iteration on an existing PR ("pedir cambios"). Even if the PR is open, the agent keeps
   * working until a workflow run different from the previous one finishes; until then it is not ready for review.
   */
  async #syncIteracion(run, pr, wf, { anterior }, base) {
    const nueva = wf && String(wf.id) !== String(anterior);
    if (!nueva) {
      const desde = Date.parse(run.actualizado ?? '');
      if (Number.isFinite(desde) && this.#now() - desde > this.#config.AGENTS_QUEUE_TIMEOUT_MINUTES * 60_000) {
        return this.#patch(run, { estado: 'pendiente_revision', pregunta: 'GitHub no ha iniciado los cambios pedidos. El pull request sigue como estaba.' });
      }
      return false;
    }
    if (wf.estado !== 'completed') return false;
    const fallo = wf.resultado === 'success' ? null : `Los cambios pedidos terminaron con error (${wf.resultado ?? 'desconocido'}). El pull request sigue como estaba. Detalle en ${wf.url}`;
    return this.#patch(run, { ...base, githubRunId: wf.id, estado: 'pendiente_revision', rama: branchOf(run), prUrl: pr.url, pregunta: fallo });
  }

  async #titulo(ticketId) {
    try {
      return (await this.#myraypa.getTicket(ticketId)).titulo;
    } catch {
      return null;
    }
  }

  async #checks(run, pr) {
    try {
      return await this.#reader.checksFor({ repo: run.repo, sha: pr.sha });
    } catch {
      return null;
    }
  }

  /** Open agents with their pull request and live checks. */
  async list() {
    const runs = await this.#myraypa.listAgentRuns({ estados: ABIERTOS });
    return Promise.all(
      runs.map(async (run) => {
        const out = { runId: run.runId, ticketId: run.ticketId, tipo: run.tipo, estado: run.estado, repo: run.repo, bloqueo: run.bloqueo ?? null };
        out.ticket = await this.#titulo(run.ticketId);
        if (run.estado === 'pendiente_revision') {
          const pr = await this.#reader.findPull({ repo: run.repo, branch: branchOf(run) }).catch(() => null);
          if (pr) {
            const checks = await this.#checks(run, pr);
            Object.assign(out, { pr, checks, ...this.#fusionable(pr, checks) });
          }
        }
        return out;
      }),
    );
  }

  /** Allowed target branches (only develop by default). If the configuration is missing the safe value applies, never "all". */
  #basesPermitidas() {
    const l = this.#config.MERGE_ALLOWED_BASES;
    return Array.isArray(l) && l.length ? l : ['develop'];
  }

  #fusionable(pr, checks) {
    let motivo = null;
    const bases = this.#basesPermitidas();
    if (!this.#merger) motivo = 'La fusión no está configurada en el servidor.';
    else if (pr.estado !== 'abierto') motivo = 'El pull request ya no está abierto.';
    else if (!bases.includes('*') && !bases.includes(pr.base)) motivo = baseNoPermitida(pr.base, bases);
    else if (pr.mergeable === false) motivo = 'El pull request tiene conflictos con la rama base.';
    else if (!checks) motivo = 'No he podido comprobar los checks.';
    else if (checks.fallando > 0) motivo = 'Hay checks fallando.';
    else if (checks.pendientes > 0) motivo = 'Hay checks en curso.';
    return { fusionable: motivo === null, motivo, sinChecks: checks?.total === 0 };
  }

  async #runAndPr(runId, { historico = false } = {}) {
    const run = await this.#myraypa.getAgentRun({ runId });
    if (!run) throw new AgentError('No existe ese agente.');
    if (!historico && run.estado !== 'pendiente_revision') throw new AgentError('Ese agente no tiene un pull request pendiente de revisión.');
    if (historico && ![...HISTORICOS, 'pendiente_revision'].includes(run.estado)) throw new AgentError('Ese agente aún no ha terminado.');
    const pr = await this.#reader.findPull({ repo: run.repo, branch: branchOf(run) });
    if (!pr) throw new AgentError('No encuentro el pull request de ese agente.');
    return { run, pr };
  }

  async diff(runId) {
    const { run, pr } = await this.#runAndPr(runId, { historico: true });
    const archivos = await this.#reader.pullFiles({ repo: run.repo, number: pr.numero });
    return { runId, pr, archivos, estado: run.estado };
  }

  /**
   * "Pedir cambios": relaunches the agent on the SAME pull request branch with the user's comment. It is still a
   * pull request that the user must review and merge themselves (the merge is tied to the SHA, which will change). App only.
   */
  async requestChanges({ runId, feedback, user }) {
    const evento = { event: 'agent_request_changes', user, runId };
    try {
      if (this.#pause?.active) throw new AgentError(this.#pause.message());
      if (!this.#dispatcher) throw new AgentError('Pedir cambios no está disponible en el servidor.');
      const texto = String(feedback ?? '').trim();
      if (texto.length < 10) throw new AgentError('Explica con algo más de detalle qué hay que cambiar.');
      if (texto.length > 1500) throw new AgentError('El comentario es demasiado largo (máximo 1500 caracteres).');
      const { run, pr } = await this.#runAndPr(runId);
      Object.assign(evento, { repo: run.repo, pr: pr.numero, sha: pr.sha, comentario: texto.slice(0, 500) });
      if (pr.estado !== 'abierto') throw new AgentError('El pull request ya no está abierto.');
      const ticket = await this.#myraypa.getTicket(run.ticketId).catch(() => null);
      const anterior = run.githubRunId ?? null;
      if (!(await this.#patch(run, { estado: 'en_curso', pregunta: marcaIteracion(anterior) }))) {
        throw new AgentError('No he podido actualizar el estado del agente en MyRAYPA.');
      }
      try {
        await this.#dispatcher.dispatchAgentWorkflow({
          repo: run.repo,
          ref: pr.base ?? run.ramaBase ?? 'main',
          ticketId: run.ticketId,
          runId: run.runId,
          tipo: run.tipo,
          titulo: ticket?.titulo ?? '',
          descripcion: ticket?.descripcion ?? '',
          prBranch: pr.rama ?? branchOf(run),
          feedback: texto,
        });
      } catch (err) {
        await this.#patch(run, { estado: 'pendiente_revision', pregunta: null }); //  the PR stays as it was
        throw new AgentError(`No he podido lanzar el agente (${err.message}).`);
      }
      await this.#audit.record({ ...evento, ok: true });
      this.#onChange();
      return { ok: true };
    } catch (err) {
      await this.#audit.record({ ...evento, ok: false, error: err.message });
      if (err instanceof AgentError) return { ok: false, error: err.message };
      throw err;
    }
  }

  /** History: finished agents (merged or failed), from newest to oldest. MyRAYPA data only; the PR is queried in the detail view. */
  async history({ limit = 30 } = {}) {
    const n = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const runs = await this.#myraypa.listAgentRuns({ estados: HISTORICOS, limit: n });
    return Promise.all(
      runs.slice(0, n).map(async (run) => ({
        runId: run.runId,
        ticketId: run.ticketId,
        ticket: await this.#titulo(run.ticketId),
        tipo: run.tipo,
        estado: run.estado,
        repo: run.repo,
        motivo: run.estado === 'fallido' ? (run.bloqueo ?? null) : null,
        prNumero: prNumero(run.pullRequest),
        prUrl: run.pullRequest ?? null,
        creado: run.creado ?? null,
        actualizado: run.actualizado ?? null,
      })),
    );
  }

  /** Merges. `sha` is the one the app showed the user and `numero` the PR number the user typed. */
  async merge({ runId, sha, numero, user }) {
    const evento = { event: 'agent_merge', user, runId };
    try {
      if (this.#pause?.active) throw new AgentError(this.#pause.message());
      const { run, pr } = await this.#runAndPr(runId);
      Object.assign(evento, { repo: run.repo, pr: pr.numero, sha });
      if (numero !== pr.numero) throw new AgentError('El número del pull request no coincide.');
      if (pr.sha !== sha) throw new AgentError('La rama ha cambiado desde que la revisaste. Vuelve a abrir el diff.');
      const checks = await this.#checks(run, pr);
      const f = this.#fusionable(pr, checks);
      if (!f.fusionable) throw new AgentError(f.motivo);
      await this.#merger.mergePull({ repo: run.repo, number: pr.numero, sha: pr.sha, titulo: pr.titulo, allowedBases: this.#basesPermitidas() });
      await this.#patch(run, { estado: 'completado' });
      const ticketCompletado = await this.#completarTicket(run, user);
      //  Leave a record on the ticket. The merge confirmation already covers this comment; if it fails, the merge is still valid.
      const comentado = await this.#comentar(run, pr, user);
      await this.#audit.record({ ...evento, ok: true, comentado, ticketCompletado });
      this.#onChange();
      return { ok: true, pr: pr.numero, comentado, ticketCompletado };
    } catch (err) {
      await this.#audit.record({ ...evento, ok: false, error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * Closes an open agent (queued, running, blocked or pending review): stops the GitHub run if it is still
   * running, closes the pull request WITHOUT merging if requested, and marks it as cancelled in MyRAYPA (it stops showing among
   * the open ones). `numero` is the PR the user saw in the app; when closing the PR it must match the real one.
   */
  async cancel({ runId, user, numero = null, cerrarPr = false }) {
    const evento = { event: 'agent_cancel', user, runId, cerrarPr };
    try {
      if (this.#pause?.active) throw new AgentError(this.#pause.message());
      const run = await this.#myraypa.getAgentRun({ runId });
      if (!run) throw new AgentError('No existe ese agente.');
      if (!ABIERTOS.includes(run.estado)) throw new AgentError('Ese agente ya no está abierto.');
      Object.assign(evento, { repo: run.repo, estadoAnterior: run.estado });
      let prCerrado = null;
      if (cerrarPr) {
        if (!this.canClosePull) throw new AgentError('El cierre de pull requests no está configurado en el servidor.');
        const pr = await this.#reader.findPull({ repo: run.repo, branch: branchOf(run) }).catch(() => null);
        if (pr?.estado === 'abierto') {
          if (numero !== pr.numero) throw new AgentError('El número del pull request no coincide.');
          await this.#merger.closePull({ repo: run.repo, number: pr.numero });
          prCerrado = pr.numero;
          evento.pr = pr.numero;
        }
      }
      if (run.githubRunId && ['en_cola', 'en_curso'].includes(run.estado)) {
        await this.#dispatcher?.cancelWorkflowRun?.({ repo: run.repo, githubRunId: run.githubRunId }).catch((err) => console.error('[agentes]', `no se ha podido parar la ejecución ${run.githubRunId}:`, err.message));
      }
      let aviso = null;
      try {
        await this.#myraypa.cancelAgentRun(runId, { type: 'voice-assistant', user, sessionId: `cancel-${runId}` });
      } catch (err) {
        //  With the PR already closed, automatic follow-up will move it to failed on its own; nothing is undone.
        if (prCerrado === null) throw err;
        aviso = 'El pull request se ha cerrado, pero MyRAYPA no ha confirmado la cancelación: el agente se actualizará en unos segundos.';
      }
      await this.#audit.record({ ...evento, ok: true, prCerrado, aviso });
      this.#onChange();
      return { ok: true, prCerrado, ...(aviso ? { aviso } : {}) };
    } catch (err) {
      await this.#audit.record({ ...evento, ok: false, error: err.message });
      return { ok: false, error: err.message };
    }
  }

  /**
   * Comment on the ticket after merging, in functional language: what changes, how to test it and limitations (the "Nota para el
   * ticket" written by the agent). If the PR doesn't include it, a short summary without technical detail.
   */
  async #comentar(run, pr, user) {
    const nota = notaParaTicket(pr.resumen);
    let texto;
    if (nota) {
      texto = `${nota}\n\nReferencia: PR #${pr.numero}.`;
    } else {
      const cabecera = `Cambio fusionado por el agente de desarrollo (PR #${pr.numero}): ${pr.titulo}.`;
      const detalle = breveResumen(pr.resumen);
      texto = (detalle ? `${cabecera} ${detalle}` : cabecera).slice(0, 480);
    }
    try {
      await this.#myraypa.commentTicket(run.ticketId, texto, { type: 'voice-assistant', user, sessionId: `fusion-${run.runId}` });
      return true;
    } catch (err) {
      console.error('[agentes]', `no se ha podido comentar el ticket ${run.ticketId}:`, err.message);
      return false;
    }
  }

  start() {
    if (this.#timer) return;
    const run = () => this.tick().catch((err) => console.error('[agentes]', err.message));
    this.#timer = setInterval(run, this.#config.AGENTS_WATCH_SECONDS * 1000);
    this.#timer.unref();
  }

  stop() {
    clearInterval(this.#timer);
    this.#timer = null;
  }
}
