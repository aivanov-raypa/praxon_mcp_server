/** GET /admin/api/connections[?refresh=1]: state of the systems Praxon connects to (see ../connections.js). Read-only. */
export function connectionRoutes({ connections }) {
  if (!connections) return [];
  return [
    {
      method: 'GET',
      path: '/admin/api/connections',
      async handler({ query }) {
        const r = await connections.check({ force: query.get('refresh') === '1' });
        return { comprobado: new Date(r.at).toISOString(), conexiones: r.conexiones };
      },
    },
  ];
}
