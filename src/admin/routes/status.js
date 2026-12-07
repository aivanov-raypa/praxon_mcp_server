import { HttpError } from '../../http/helpers.js';

/**
 * GET  /admin/api/status                  pause, budget and counters.
 * POST /admin/api/pause { on, motivo? }   emergency switch: while it is on, Praxon makes no changes.
 */
export function statusRoutes({ pause, budget, registry, alerts = null, startedAt = Date.now() }) {
  return [
    {
      method: 'GET',
      path: '/admin/api/status',
      async handler() {
        const tools = registry.list();
        return {
          pause: pause?.info() ?? null,
          budget: budget?.status() ?? null,
          tools: { total: tools.length, disabled: tools.filter((t) => registry.isDisabled(t.name)).length },
          uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
          avisos: alerts ? { ultimo: alerts.lastRaisedAt ? new Date(alerts.lastRaisedAt).toISOString() : null } : null,
        };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/pause',
      async handler({ session, body }) {
        if (!pause) throw new HttpError(501, 'La pausa no está disponible.');
        if (typeof body.on !== 'boolean') throw new HttpError(400, 'Petición no válida.');
        const user = `admin:${session.email}`;
        if (body.on) await pause.engage({ user, motivo: typeof body.motivo === 'string' && body.motivo ? body.motivo.slice(0, 200) : 'desde la consola' });
        else await pause.release({ user });
        return { pause: pause.info() };
      },
    },
  ];
}
