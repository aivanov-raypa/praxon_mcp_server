import { okrTools } from './tools.js';
import { okrGestionTools } from './tools-gestion.js';

/** Conector de OKR (objetivos trimestrales de MyRAYPA): consulta y gestión diaria, toda escritura con confirmación. La administración del módulo no existe aquí. */
export function createOkrConnector({ client }) {
  return { name: 'okr', tools: [...okrTools(client), ...okrGestionTools(client)] };
}
