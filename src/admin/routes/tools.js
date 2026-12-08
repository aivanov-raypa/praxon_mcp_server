import { HttpError } from '../../http/helpers.js';
import { detailOf } from '../tool_detail.js';

/**
 * GET  /admin/api/tools                  every registered tool and whether it is enabled.
 * POST /admin/api/tools/toggle { name, enabled }
 * The console can only switch OFF and back ON what is already registered: it cannot create tools or change their risk.
 */
export function toolRoutes({ registry, toolControl, audit }) {
  return [
    {
      method: 'GET',
      path: '/admin/api/tools',
      async handler() {
        const tools = registry.list().map((t) => ({
          name: t.name,
          connector: t.connector,
          risk: t.risk,
          description: t.description,
          enabled: !registry.isDisabled(t.name),
          detail: detailOf(t),
        }));
        return { tools };
      },
    },
    {
      method: 'POST',
      path: '/admin/api/tools/toggle',
      async handler({ session, body }) {
        if (typeof body.name !== 'string' || typeof body.enabled !== 'boolean') throw new HttpError(400, 'Petición no válida.');
        const tool = registry.get(body.name);
        if (!tool) throw new HttpError(404, 'Esa herramienta no existe.');
        // Audit first: a change is never applied without its record.
        await audit.record({ event: 'admin_tool_toggled', admin: session.email, target: tool.name, enabled: body.enabled });
        await toolControl.set(tool.name, body.enabled);
        return { name: tool.name, enabled: body.enabled };
      },
    },
  ];
}
