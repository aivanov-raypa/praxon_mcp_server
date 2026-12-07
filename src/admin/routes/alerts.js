/**
 * GET /admin/api/alerts: what the console's bell shows. The alerts that were raised (recorded in the audit as `alert_raised`, with
 * or without email configured), the rules that raise them and whether the email goes out. Read-only; never the addresses.
 */
export function alertRoutes({ audit, alerts }) {
  if (!alerts) return [];
  return [
    {
      method: 'GET',
      path: '/admin/api/alerts',
      async handler() {
        const events = await audit.tail({ event: 'alert_raised', limit: 30 });
        const recientes = events
          .map((e) => ({ ts: e.ts, regla: e.rule, titulo: e.title, veces: e.count, ventanaMin: e.windowMinutes, omitidos: e.skipped ?? 0, enviado: Boolean(e.emailed), ultimo: e.last ?? null }))
          .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts));
        return { correo: { activo: alerts.enabled, destinos: alerts.recipients }, reglas: alerts.rules, recientes };
      },
    },
  ];
}
