import { z } from 'zod';
import { defineTool } from '../../../tools/registry.js';
import { ticketId } from './shared.js';

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Link to a MyRAYPA ticket in the browser. Only offered when MYRAYPA_TICKET_URL (an https template with {id}) is configured. */
export function enlacesTools({ ticketUrl } = {}) {
  if (!ticketUrl) return [];
  return [
    defineTool({
      connector: 'myraypa',
      name: 'abrir_ticket',
      risk: 'read',
      description:
        'Da al usuario un botón para abrir un ticket de MyRAYPA en su navegador. Úsala cuando pida el enlace o quiera abrirlo, y al terminar de crear o localizar un ticket. Necesitas el id real (de listar_tickets o detalle_ticket): no lo inventes. Pasa un título corto. El enlace lo construye el servidor: no escribas ni repitas la dirección, di solo que tiene el botón.',
      input: z.object({ id: ticketId, titulo: z.string().trim().max(120).optional() }),
      execute: async ({ id, titulo }) => {
        if (!SAFE_ID.test(id)) return { listo: false, motivo: 'Ese identificador de ticket no es válido.' };
        const enlace = ticketUrl.replace('{id}', encodeURIComponent(id));
        const t = (titulo ?? '').replace(/[\r\n]+/g, ' ').slice(0, 120) || `Ticket ${id}`;
        return { listo: true, _bloques: [{ tipo: 'registro', objeto: 'Ticket', titulo: t, enlace }] };
      },
    }),
  ];
}
