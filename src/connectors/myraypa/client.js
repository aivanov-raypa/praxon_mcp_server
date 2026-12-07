import { MyraypaError } from './errors.js';
import { currentUserEmail } from '../../engine/identity.js';

/**
 * Client for the MyRAYPA HTTP API. The assistant talks to MyRAYPA ONLY through this API, with its own
 * limited-permission credential, never directly to MongoDB. The enabled-projects filter and the
 * per-project autonomy level are enforced by the API, not the model.
 *
 * ROUTES: implemented in raypa-platform (backend/routes/assistant.routes.js, mounted at /api/assistant).
 * Full contract in docs/myraypa-api.md. All of them are covered here.
 */
export const ROUTES = {
  projects: () => '/assistant/projects',
  tickets: () => '/assistant/tickets',
  ticket: (id) => `/assistant/tickets/${id}`,
  comments: (id) => `/assistant/tickets/${id}/comments`,
  summary: (id) => `/assistant/projects/${id}/summary`,
  priorities: (id) => `/assistant/projects/${id}/priorities`,
  runs: () => '/assistant/agent-runs',
  runsList: () => '/assistant/agent-runs/lista',
  run: (id) => `/assistant/agent-runs/${id}`,
  cancelRun: (id) => `/assistant/agent-runs/${id}/cancel`,
  roadmaps: () => '/assistant/roadmaps',
  roadmap: (id) => `/assistant/roadmaps/${id}`,
  roadmapElements: (id) => `/assistant/roadmaps/${id}/elementos`,
  roadmapElement: (id, elementId) => `/assistant/roadmaps/${id}/elementos/${elementId}`,
  roadmapMilestones: (id) => `/assistant/roadmaps/${id}/hitos`,
  roadmapMilestone: (id, hitoId) => `/assistant/roadmaps/${id}/hitos/${hitoId}`,
  projectMilestones: (id) => `/assistant/projects/${id}/hitos`,
  projectMilestone: (id, hitoId) => `/assistant/projects/${id}/hitos/${hitoId}`,
  ticketFull: (id) => `/assistant/tickets/${id}/detalle`,
  ticketAttachments: (id) => `/assistant/tickets/${id}/adjuntos`,
  ticketImages: (id) => `/assistant/tickets/${id}/imagenes`,
  ticketImage: (id, n) => `/assistant/tickets/${id}/imagenes/${encodeURIComponent(n)}`,
  ticketDocuments: (id) => `/assistant/tickets/${id}/adjuntos`,
  ticketAttachment: (id, ref) => `/assistant/tickets/${id}/adjuntos/${encodeURIComponent(ref)}`,
  ticketDates: (id) => `/assistant/tickets/${id}/fechas`,
  ticketHours: (id) => `/assistant/tickets/${id}/horas`,
  ticketLabels: (id) => `/assistant/tickets/${id}/etiquetas`,
  ticketChecklist: (id) => `/assistant/tickets/${id}/checklist`,
  ticketChecklistItem: (id, itemId) => `/assistant/tickets/${id}/checklist/${encodeURIComponent(itemId)}`,
  ticketFields: (id) => `/assistant/tickets/${id}/campos`,
  ticketSubtasks: (id) => `/assistant/tickets/${id}/subtareas`,
  ticketParticipants: (id) => `/assistant/tickets/${id}/participantes`,
  projectLabels: (id) => `/assistant/projects/${id}/etiquetas`,
  projectFields: (id) => `/assistant/projects/${id}/campos`,
  projectMembers: (id) => `/assistant/projects/${id}/miembros`,
  projectReport: (id) => `/assistant/projects/${id}/informe`,
  workload: () => '/assistant/informes/carga',
  hoursReport: () => '/assistant/informes/horas',
  okrObjectives: () => '/assistant/okr/objectives',
  okrObjective: (id) => `/assistant/okr/objectives/${encodeURIComponent(id)}`,
  okrPlanning: () => '/assistant/okr/planning',
  okrClosed: () => '/assistant/okr/results/closed',
  okrDirectory: () => '/assistant/okr/directory',
  okrTeam: () => '/assistant/okr/team',
  okrPersonObjectives: (id) => `/assistant/okr/people/${encodeURIComponent(id)}/objectives`,
  okrPersonEvolution: (id) => `/assistant/okr/people/${encodeURIComponent(id)}/evolution`,
  okrApprovals: () => '/assistant/okr/approvals',
  okrPanel: () => '/assistant/okr/panel',
  okrSummary: () => '/assistant/okr/summary',
  okrQuarters: () => '/assistant/okr/quarters',
  okrProjects: () => '/assistant/okr/projects',
  okrKpis: () => '/assistant/okr/kpis',
  okrObjectivesBase: () => '/assistant/okr/objectives',
  okrObjectiveAction: (id, action) => `/assistant/okr/objectives/${encodeURIComponent(id)}/${action}`,
  okrReview: () => '/assistant/okr/review',
  okrDeleteCheckin: (krId, period) => `/assistant/okr/krs/${encodeURIComponent(krId)}/checkins/${encodeURIComponent(period)}`,
  okrVerify: (krId) => `/assistant/okr/krs/${encodeURIComponent(krId)}/verify`,
  okrCheckin: (krId) => `/assistant/okr/krs/${encodeURIComponent(krId)}/checkin`,
  okrMilestone: (krId) => `/assistant/okr/krs/${encodeURIComponent(krId)}/milestone`,
  deviceRedeem: () => '/assistant/devices/redeem',
  deviceVerify: () => '/assistant/devices/verify',
  userVerify: () => '/assistant/users/verify',
  devicesMine: () => '/assistant/devices/mine',
  deviceRevoke: (id) => `/assistant/devices/${encodeURIComponent(id)}/revoke`,
};

export class HttpMyraypaClient {
  #baseUrl;
  #token;
  #fetch;
  #timeoutMs;

  constructor({ baseUrl, token, fetchImpl = fetch, timeoutMs = 10_000 }) {
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#token = token;
    this.#fetch = fetchImpl;
    this.#timeoutMs = timeoutMs;
  }

  async #request(method, path, { query, body, timeoutMs } = {}) {
    const url = new URL(this.#baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
    let res;
    const actingAs = currentUserEmail();
    try {
      res = await this.#fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.#token}`,
          Accept: 'application/json',
          ...(actingAs ? { 'X-Assistant-User': actingAs } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs ?? this.#timeoutMs),
      });
    } catch (err) {
      throw Object.assign(new MyraypaError(`No he podido conectar con MyRAYPA (${err.name === 'TimeoutError' ? 'tiempo agotado' : err.message}).`, 503), { network: true });
    }
    if (!res.ok) {
      const detail = await res.json().then((j) => j?.message).catch(() => undefined);
      const base = { 400: 'Petición no válida', 401: 'Credencial del asistente no válida', 403: 'No permitido para el asistente en ese proyecto', 404: 'No encontrado' }[res.status] ?? `Error de MyRAYPA (${res.status})`;
      throw new MyraypaError(detail ? `${base}: ${detail}` : base, res.status);
    }
    return res.status === 204 ? null : res.json();
  }

  /** Redeems a pairing code: { token, deviceId, name }. Throws MyraypaError (400/401) if invalid. */
  redeemDevice(code, deviceName) {
    return this.#request('POST', ROUTES.deviceRedeem(), { body: { code, deviceName } });
  }
  /** Checks a device token: { ok, email, username, deviceId, groups } or { ok:false }. */
  verifyDevice(token) {
    return this.#request('POST', ROUTES.deviceVerify(), { body: { token } });
  }
  /** Web gateway: can this person use Praxon from the web, and with which groups? { ok, email, username, groups, webEnabled } or { ok:false }. */
  verifyUser(email) {
    return this.#request('POST', ROUTES.userVerify(), { body: { email } });
  }
  /** Active devices of the acting user: { devices:[{id,name,createdAt,lastSeenAt}] }. */
  listMyDevices() {
    return this.#request('GET', ROUTES.devicesMine());
  }
  /** Revokes one of the user's own devices. */
  revokeMyDevice(id) {
    return this.#request('POST', ROUTES.deviceRevoke(id));
  }
  listProjects() {
    return this.#request('GET', ROUTES.projects());
  }
  listTickets({ proyectoId, estado, prioridad, asignado, texto, mostrar, limit, creadosDesde, comentadosDesde } = {}) {
    return this.#request('GET', ROUTES.tickets(), { query: { proyecto: proyectoId, estado, prioridad, asignado, texto, mostrar, limit, creadosDesde, comentadosDesde } });
  }
  getTicket(id) {
    return this.#request('GET', ROUTES.ticket(id));
  }
  /** OKR (read-only). MyRAYPA applies the module permissions as the acting user. */
  okrObjectives({ quarter } = {}) {
    return this.#request('GET', ROUTES.okrObjectives(), { query: { quarter } });
  }
  okrObjective(id) {
    return this.#request('GET', ROUTES.okrObjective(id));
  }
  okrPlanning({ quarter } = {}) {
    return this.#request('GET', ROUTES.okrPlanning(), { query: { quarter } });
  }
  okrClosed({ limit } = {}) {
    return this.#request('GET', ROUTES.okrClosed(), { query: { limit } });
  }
  okrDirectory({ q } = {}) {
    return this.#request('GET', ROUTES.okrDirectory(), { query: { q } });
  }
  okrTeam({ quarter, userId } = {}) {
    return this.#request('GET', ROUTES.okrTeam(), { query: { quarter, userId } });
  }
  okrPersonObjectives(userId, { quarter } = {}) {
    return this.#request('GET', ROUTES.okrPersonObjectives(userId), { query: { quarter } });
  }
  okrPersonEvolution(userId, { from, to } = {}) {
    return this.#request('GET', ROUTES.okrPersonEvolution(userId), { query: { from, to } });
  }
  okrApprovals({ quarter } = {}) {
    return this.#request('GET', ROUTES.okrApprovals(), { query: { quarter } });
  }
  okrPanel({ quarter } = {}) {
    return this.#request('GET', ROUTES.okrPanel(), { query: { quarter } });
  }
  okrSummary({ quarter } = {}) {
    return this.#request('GET', ROUTES.okrSummary(), { query: { quarter } });
  }
  okrQuarters() {
    return this.#request('GET', ROUTES.okrQuarters());
  }
  okrProjects() {
    return this.#request('GET', ROUTES.okrProjects());
  }
  okrKpis() {
    return this.#request('GET', ROUTES.okrKpis());
  }
  /** OKR writes: MyRAYPA decides per objective whether the person may (owner, approvers, planning window). */
  okrCreate(body) {
    return this.#request('POST', ROUTES.okrObjectivesBase(), { body });
  }
  okrUpdate(id, body) {
    return this.#request('PATCH', ROUTES.okrObjective(id), { body });
  }
  okrDelete(id) {
    return this.#request('DELETE', ROUTES.okrObjective(id));
  }
  okrAssign(id, body) {
    return this.#request('POST', ROUTES.okrObjectiveAction(id, 'assign'), { body });
  }
  okrSetProject(id, projectId) {
    return this.#request('PUT', ROUTES.okrObjectiveAction(id, 'project'), { body: { projectId } });
  }
  okrApprove(id, body = {}) {
    return this.#request('POST', ROUTES.okrObjectiveAction(id, 'approve'), { body });
  }
  okrReturn(id, body) {
    return this.#request('POST', ROUTES.okrObjectiveAction(id, 'return'), { body });
  }
  okrClose(id, body = {}) {
    return this.#request('POST', ROUTES.okrObjectiveAction(id, 'close'), { body });
  }
  okrRollover(id, body = {}) {
    return this.#request('POST', ROUTES.okrObjectiveAction(id, 'rollover'), { body });
  }
  okrDeleteCheckin(krId, period) {
    return this.#request('DELETE', ROUTES.okrDeleteCheckin(krId, period));
  }
  okrVerify(krId, verified) {
    return this.#request('PUT', ROUTES.okrVerify(krId), { body: { verified } });
  }
  okrReview(body) {
    return this.#request('POST', ROUTES.okrReview(), { body });
  }
  /** Monthly check-in of a KR: { period, value?, forecastStatus?, comment?, nextAction? }. */
  okrCheckin(krId, body) {
    return this.#request('PUT', ROUTES.okrCheckin(krId), { body });
  }
  /** Marks or reopens a milestone: { done, evidence? }. */
  okrMilestone(krId, body) {
    return this.#request('PUT', ROUTES.okrMilestone(krId), { body });
  }
  projectSummary(proyectoId) {
    return this.#request('GET', ROUTES.summary(proyectoId));
  }
  /** Uploads a document (Buffer) to the ticket, or to a new comment on the ticket. */
  attachDocument(id, { nombre, buffer, destino = 'ticket', comentario }, origin) {
    return this.#request('POST', ROUTES.ticketDocuments(id), { body: { nombre, contenidoBase64: buffer.toString('base64'), destino, ...(comentario && { comentario }), origin }, timeoutMs: 60_000 });
  }
  createTicket(datos, origin) {
    return this.#request('POST', ROUTES.tickets(), { body: { ...datos, origin } });
  }
  updateTicket(id, cambios, origin) {
    return this.#request('PATCH', ROUTES.ticket(id), { body: { ...cambios, origin } });
  }
  commentTicket(id, texto, origin) {
    return this.#request('POST', ROUTES.comments(id), { body: { texto, origin } });
  }
  reorderPriorities(proyectoId, orden, origin) {
    return this.#request('PUT', ROUTES.priorities(proyectoId), { body: { orden, origin } });
  }
  createAgentRun({ ticketId, tipo }, origin) {
    return this.#request('POST', ROUTES.runs(), { body: { ticketId, tipo, origin } });
  }
  async getAgentRun({ runId, ticketId }) {
    const r = await this.#request('GET', ROUTES.runs(), { query: { runId, ticketId } });
    return r ?? null;
  }
  // ── Extended detail, hours, labels, checklist, fields, subtasks, participants and reports ──
  getTicketFull(id) {
    return this.#request('GET', ROUTES.ticketFull(id));
  }
  listTicketAttachments(id) {
    return this.#request('GET', ROUTES.ticketAttachments(id));
  }
  listTicketImages(id) {
    return this.#request('GET', ROUTES.ticketImages(id));
  }
  /** A ticket image in base64: { imagen, mediaType, base64, bytes, aviso }. Longer timeout: downloads from storage. */
  readTicketImage(id, n) {
    return this.#request('GET', ROUTES.ticketImage(id, n), { timeoutMs: 30_000 });
  }
  readTicketAttachment(id, ref, desde) {
    return this.#request('GET', ROUTES.ticketAttachment(id, ref), { query: { desde } });
  }
  setTicketDates(id, cambios, origin) {
    return this.#request('PATCH', ROUTES.ticketDates(id), { body: { ...cambios, origin } });
  }
  logHours(id, datos, origin) {
    return this.#request('POST', ROUTES.ticketHours(id), { body: { ...datos, origin } });
  }
  changeLabels(id, cambios, origin) {
    return this.#request('PATCH', ROUTES.ticketLabels(id), { body: { ...cambios, origin } });
  }
  addChecklistItem(id, texto, origin) {
    return this.#request('POST', ROUTES.ticketChecklist(id), { body: { texto, origin } });
  }
  updateChecklistItem(id, itemId, cambios, origin) {
    return this.#request('PATCH', ROUTES.ticketChecklistItem(id, itemId), { body: { ...cambios, origin } });
  }
  setCustomField(id, datos, origin) {
    return this.#request('PUT', ROUTES.ticketFields(id), { body: { ...datos, origin } });
  }
  createSubtask(id, datos, origin) {
    return this.#request('POST', ROUTES.ticketSubtasks(id), { body: { ...datos, origin } });
  }
  changeParticipants(id, cambios, origin) {
    return this.#request('PATCH', ROUTES.ticketParticipants(id), { body: { ...cambios, origin } });
  }
  listLabels(proyectoId) {
    return this.#request('GET', ROUTES.projectLabels(proyectoId));
  }
  listCustomFields(proyectoId) {
    return this.#request('GET', ROUTES.projectFields(proyectoId));
  }
  listMembers(proyectoId) {
    return this.#request('GET', ROUTES.projectMembers(proyectoId));
  }
  projectReport(proyectoId, { desde, hasta } = {}) {
    return this.#request('GET', ROUTES.projectReport(proyectoId), { query: { desde, hasta } });
  }
  workload({ proyectoId } = {}) {
    return this.#request('GET', ROUTES.workload(), { query: { proyecto: proyectoId } });
  }
  hoursReport({ proyectoId, usuario, desde, hasta } = {}) {
    return this.#request('GET', ROUTES.hoursReport(), { query: { proyecto: proyectoId, usuario, desde, hasta } });
  }
  // ── Roadmaps and milestones ──
  listRoadmaps({ proyectoId, texto, limit } = {}) {
    return this.#request('GET', ROUTES.roadmaps(), { query: { proyecto: proyectoId, texto, limit } });
  }
  getRoadmap(id) {
    return this.#request('GET', ROUTES.roadmap(id));
  }
  addRoadmapElement(roadmapId, datos, origin) {
    return this.#request('POST', ROUTES.roadmapElements(roadmapId), { body: { ...datos, origin } });
  }
  updateRoadmapElement(roadmapId, elementId, cambios, origin) {
    return this.#request('PATCH', ROUTES.roadmapElement(roadmapId, elementId), { body: { ...cambios, origin } });
  }
  addRoadmapMilestone(roadmapId, datos, origin) {
    return this.#request('POST', ROUTES.roadmapMilestones(roadmapId), { body: { ...datos, origin } });
  }
  updateRoadmapMilestone(roadmapId, hitoId, cambios, origin) {
    return this.#request('PATCH', ROUTES.roadmapMilestone(roadmapId, hitoId), { body: { ...cambios, origin } });
  }
  listProjectMilestones(proyectoId) {
    return this.#request('GET', ROUTES.projectMilestones(proyectoId));
  }
  addProjectMilestone(proyectoId, datos, origin) {
    return this.#request('POST', ROUTES.projectMilestones(proyectoId), { body: { ...datos, origin } });
  }
  updateProjectMilestone(proyectoId, hitoId, cambios, origin) {
    return this.#request('PATCH', ROUTES.projectMilestone(proyectoId, hitoId), { body: { ...cambios, origin } });
  }
  /** Open agents (queued, running, blocked or pending review) or the given statuses. */
  async listAgentRuns({ estados, limit } = {}) {
    const r = await this.#request('GET', ROUTES.runsList(), { query: { estados: estados?.join(','), limit } });
    return Array.isArray(r) ? r : [];
  }
  /** Agent progress: status, branch, prUrl, githubRunId, question. */
  patchAgentRun(runId, cambios) {
    return this.#request('PATCH', ROUTES.run(runId), { body: cambios });
  }
  cancelAgentRun(runId, origin) {
    return this.#request('POST', ROUTES.cancelRun(runId), { body: { origin } });
  }
}
