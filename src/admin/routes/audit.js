import { HttpError } from '../../http/helpers.js';

const MAX_LIMIT = 200;
const text = (v, max) => (v ? String(v).slice(0, max) : undefined);

/** GET /admin/api/audit?event&org&user&texto&desde&limit: audit viewer (read-only). Every consultation is itself audited. */
export function auditRoutes({ audit }) {
  return [
    {
      method: 'GET',
      path: '/admin/api/audit',
      async handler({ session, query }) {
        const desde = text(query.get('desde'), 40);
        if (desde && Number.isNaN(Date.parse(desde))) throw new HttpError(400, 'La fecha no es válida.');
        const filters = {
          event: text(query.get('event'), 80),
          org: text(query.get('org'), 40),
          user: text(query.get('user'), 80),
          texto: text(query.get('texto'), 100),
          desde,
          limit: Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(query.get('limit'), 10) || 50)),
        };
        const events = await audit.tail(filters);
        await audit.record({ event: 'admin_audit_viewed', admin: session.email, filters: { ...filters, limit: undefined } });
        return { events, limit: filters.limit };
      },
    },
  ];
}
