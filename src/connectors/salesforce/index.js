import { knowledgeTools } from './tools/knowledge.js';
import { readTools } from './tools/read.js';

/**
 * Salesforce connector for the service agents. `client` is a FakeSalesforce today and the HTTP one later;
 * both implement the same methods and receive the actor ({ org, user }) first.
 */
export function createSalesforceConnector({ client, knowledge = null }) {
  return { name: 'salesforce', tools: [...readTools(client), ...(knowledge ? knowledgeTools({ client, knowledge }) : [])] };
}
