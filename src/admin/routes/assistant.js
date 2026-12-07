import { runAsUser } from '../../engine/identity.js';
import { HttpError } from '../../http/helpers.js';

/**
 * What the mobile app shows in its menu, for the console (same services, same answers, without the WebSocket):
 *   GET  /admin/api/panel?panel=hoy|memoria|devices[&f.<filter>=<value>]   generic panel (see src/server/panels.js)
 *   POST /admin/api/panel/action { panel, accion, id, valor? }             action on a panel (audited by the panel itself)
 *   GET  /admin/api/usage[?refresh=1]                                      consumption of Anthropic, ElevenLabs and GitHub
 *   GET  /admin/api/agents | /agents/history?limit | /agents/diff?runId    development agents and their pull requests
 *   POST /admin/api/agents/merge | /agents/cancel | /agents/changes
 *   GET  /admin/api/proposals, POST /proposals/run | /proposals/decision | /proposals/group   automatic review
 * Status, audit and tools have their own pages. The administrator acts as an identity of kind `admin`: whoever is signed in has
 * already passed password and second factor, so they are an approver (server.canApprove). Nothing here exists if the service is off.
 */
const PANELS = new Set(['hoy', 'memoria', 'devices']);
const ACTION_PANELS = new Set(['memoria', 'devices']);

const text = (value, min, max, what) => {
  if (typeof value !== 'string' || value.trim().length < min || value.length > max) throw new HttpError(400, `${what} no es válido.`);
  return value;
};
const off = (what) => new HttpError(501, what);
/** Agent data comes from MyRAYPA and GitHub: when they cannot be reached it is an upstream failure with a reason, not an "internal error". */
const upstream = async (work) => {
  try {
    return await work();
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('[agentes]', err.stack ?? err.message); // the cause (and where it came from) goes to the server log, never to the screen
    throw new HttpError(502, 'No he podido consultar los agentes: el servidor no llega a MyRAYPA o a GitHub. Revisa MYRAYPA_MODE, MYRAYPA_URL y la conexión de red del servidor.');
  }
};

export function assistantRoutes({ panels = null, usage = null, agents = null, triage = null, tickets = null, groups = ['base', 'tickets', 'agentes'] }) {
  const identity = (session) => ({ kind: 'admin', user: `admin:${session.email}`, email: null, displayEmail: session.email, key: `admin:${session.email}`, groups, deviceId: null });
  const needPanels = () => panels ?? (() => { throw off('Los paneles no están disponibles.'); })();
  const needAgents = () => agents ?? (() => { throw off('El seguimiento de agentes no está configurado (falta GITHUB_READ_TOKEN).'); })();
  const needTriage = () => triage ?? (() => { throw off('La revisión automática no está disponible.'); })();

  return [
    {
      // One-time ticket for the chat WebSocket (see ws-tickets.js).
      method: 'POST',
      path: '/admin/api/ws-ticket',
      async handler({ session, req }) {
        if (!tickets) throw off('El chat no está disponible.');
        return { ticket: tickets.issue(session.email, { token: req.adminToken, sessionExpiresAt: session.expiresAt }) };
      },
    },
    {
      method: 'GET',
      path: '/admin/api/panel',
      async handler({ session, query }) {
        const panel = query.get('panel');
        if (!PANELS.has(panel)) throw new HttpError(400, 'Ese panel no existe.');
        const filtros = {};
        for (const [key, value] of query) if (key.startsWith('f.') && key.length <= 42 && Object.keys(filtros).length < 8) filtros[key.slice(2)] = value.slice(0, 80);
        try {
          return await runAsUser(null, () => needPanels().get({ panel, filtros }, identity(session)));
        } catch (err) {
          if (err.name === 'PanelError') throw new HttpError(400, err.message);
          throw err;
        }
      },
    },
    {
      method: 'POST',
      path: '/admin/api/panel/action',
      async handler({ session, body }) {
        if (!ACTION_PANELS.has(body.panel)) throw new HttpError(400, 'Ese panel no existe.');
        const msg = { panel: body.panel, accion: text(body.accion, 1, 40, 'La acción'), id: text(body.id, 1, 100, 'El identificador') };
        if (body.valor !== undefined) msg.valor = text(body.valor, 0, 80, 'El valor');
        return runAsUser(null, () => needPanels().action(msg, identity(session)));
      },
    },
    {
      method: 'GET',
      path: '/admin/api/usage',
      async handler({ query }) {
        if (!usage) throw off('El panel de consumos no está disponible.');
        return usage.get({ refresh: query.get('refresh') === '1' });
      },
    },
    {
      method: 'GET',
      path: '/admin/api/agents',
      async handler() {
        const a = needAgents();
        return { canMerge: Boolean(a.canMerge), canRequestChanges: Boolean(a.canRequestChanges), canCancel: Boolean(a.canCancel), canClosePull: Boolean(a.canClosePull), items: await upstream(() => a.list()) };
      },
    },
    {
      method: 'GET',
      path: '/admin/api/agents/history',
      async handler({ query }) {
        const limit = Number(query.get('limit') ?? 30);
        return { items: await upstream(() => needAgents().history({ limit: Number.isInteger(limit) ? Math.min(100, Math.max(1, limit)) : 30 })) };
      },
    },
    {
      method: 'GET',
      path: '/admin/api/agents/diff',
      async handler({ query }) {
        const runId = text(query.get('runId'), 1, 64, 'El agente');
        return needAgents().diff(runId).catch((err) => ({ error: err.message }));
      },
    },
    {
      method: 'POST',
      path: '/admin/api/agents/merge',
      async handler({ session, body }) {
        const runId = text(body.runId, 1, 64, 'El agente');
        if (typeof body.sha !== 'string' || !/^[0-9a-f]{40}$/.test(body.sha)) throw new HttpError(400, 'El SHA no es válido.');
        if (!Number.isInteger(body.numero) || body.numero <= 0) throw new HttpError(400, 'El número de pull request no es válido.');
        return needAgents().merge({ runId, sha: body.sha, numero: body.numero, user: identity(session).user });
      },
    },
    {
      method: 'POST',
      path: '/admin/api/agents/cancel',
      async handler({ session, body }) {
        const runId = text(body.runId, 1, 64, 'El agente');
        const cerrarPr = body.cerrarPr === true;
        if (cerrarPr && (!Number.isInteger(body.numero) || body.numero <= 0)) throw new HttpError(400, 'Falta el número de pull request.');
        return needAgents().cancel({ runId, user: identity(session).user, numero: cerrarPr ? body.numero : null, cerrarPr });
      },
    },
    {
      method: 'POST',
      path: '/admin/api/agents/changes',
      async handler({ session, body }) {
        return upstream(() => needAgents().requestChanges({ runId: text(body.runId, 1, 64, 'El agente'), feedback: text(body.feedback, 1, 1500, 'El comentario'), user: identity(session).user }));
      },
    },
    {
      method: 'GET',
      path: '/admin/api/proposals',
      async handler() {
        return needTriage().view();
      },
    },
    {
      method: 'POST',
      path: '/admin/api/proposals/run',
      async handler({ session }) {
        const t = needTriage();
        await t.run({ user: identity(session).user, trigger: 'manual' }).catch(() => {
          throw new HttpError(502, 'No se ha podido hacer la revisión. Inténtalo de nuevo.');
        });
        return t.view();
      },
    },
    {
      method: 'POST',
      path: '/admin/api/proposals/decision',
      async handler({ session, body }) {
        const t = needTriage();
        if (typeof body.accepted !== 'boolean') throw new HttpError(400, 'La decisión no es válida.');
        const result = await t.decide({ briefingId: text(body.briefingId, 1, 100, 'La revisión'), actionId: text(body.actionId, 1, 100, 'La acción'), accepted: body.accepted, user: identity(session).user });
        return { ...result, view: t.view() };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/proposals/group',
      async handler({ session, body }) {
        const t = needTriage();
        if (!Array.isArray(body.aprobar) || body.aprobar.length > 50) throw new HttpError(400, 'Las acciones no son válidas.');
        const aprobar = body.aprobar.map((id) => text(id, 1, 100, 'La acción'));
        const result = await t.decideGroup({ briefingId: text(body.briefingId, 1, 100, 'La revisión'), grupo: text(body.grupo, 1, 100, 'El grupo'), aprobar, user: identity(session).user });
        return { ...result, view: t.view() };
      },
    },
  ];
}
