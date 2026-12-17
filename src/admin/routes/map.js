import { HttpError } from '../../http/helpers.js';
import { CORE, buildMap, toolsOf, WINDOWS, DEFAULT_WINDOW } from '../network.js';

/**
 * GET  /admin/api/map?ventana=1h|24h|7d|30d     the map: nodes, links, traffic and activity of every connection.
 * GET  /admin/api/map/:id/events?ventana=       the latest audit events of that connection's tools (newest first).
 * POST /admin/api/map/connection { id, enabled } switches a whole connection off or back on (see ToolControl.setConnector).
 * Like the per-tool switch, the console can only turn OFF and back ON what exists: it cannot create connections or widen access.
 * Switching a connection back on leaves each tool's own switch as it was.
 */
export function mapRoutes({ registry, toolControl, audit, connections, pause = null, budget = null }) {
  const windowOf = (query) => (WINDOWS[query.get('ventana')] ? query.get('ventana') : DEFAULT_WINDOW);
  return [
    {
      method: 'GET',
      path: '/admin/api/map',
      async handler({ query }) {
        const ventana = windowOf(query);
        const [checked, stats] = await Promise.all([
          connections ? connections.check({ force: query.get('refresh') === '1' }) : { conexiones: [] },
          audit.toolStats({ desde: Date.now() - WINDOWS[ventana].ms, bucketMs: WINDOWS[ventana].bucketMs }),
        ]);
        return buildMap({ conexiones: checked.conexiones, registry, stats, ventana, pausa: pause ? (({ info = pause.info() } = {}) => (info ? { activa: true, motivo: info.motivo ?? null, desde: info.desde ?? null } : { activa: false }))() : null, budget: budget?.status() ?? null });
      },
    },
    {
      method: 'GET',
      path: '/admin/api/map/:id/events',
      async handler({ query, req }) {
        const id = String(req.params?.id ?? '');
        const tools = toolsOf(registry, id).map((t) => t.name);
        if (!tools.length) throw new HttpError(404, 'Esa conexión no tiene actividad registrada.');
        const desde = new Date(Date.now() - WINDOWS[windowOf(query)].ms).toISOString();
        // Only what the page shows: arguments, results and error texts of the calls stay in the audit.
        const eventos = await audit.tail({ limit: 25, event: 'tool_call', tools, desde });
        return { eventos: eventos.map(({ ts, tool, ok, user, risk, durationMs }) => ({ ts, tool, ok, user, risk, durationMs })) };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/map/connection',
      async handler({ session, body }) {
        if (typeof body.id !== 'string' || typeof body.enabled !== 'boolean') throw new HttpError(400, 'Petición no válida.');
        if (body.id === CORE || !toolsOf(registry, body.id).length) throw new HttpError(404, 'Esa conexión no se puede activar ni desactivar desde aquí.');
        // Audit first: a change is never applied without its record.
        await audit.record({ event: 'admin_connection_toggled', admin: session.email, target: body.id, enabled: body.enabled });
        await toolControl.setConnector(body.id, body.enabled);
        return { id: body.id, enabled: body.enabled };
      },
    },
  ];
}
