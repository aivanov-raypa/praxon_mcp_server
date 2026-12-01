import { okrTools } from './tools.js';

/** Conector de OKR (objetivos trimestrales de MyRAYPA): consulta, y check-in e hitos con confirmación. Aprobar, cerrar y crear no existen aquí. */
export function createOkrConnector({ client }) {
  return { name: 'okr', tools: okrTools(client) };
}
