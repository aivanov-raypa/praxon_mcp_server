import { okrTools } from './tools.js';
import { okrGestionTools } from './tools-gestion.js';

/** OKR connector (MyRAYPA quarterly objectives): querying and day-to-day management, every write with confirmation. Module administration does not exist here. */
export function createOkrConnector({ client }) {
  return { name: 'okr', tools: [...okrTools(client), ...okrGestionTools(client)] };
}
