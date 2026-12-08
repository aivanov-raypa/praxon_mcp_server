import { knowledgeTools } from './tools/knowledge.js';
import { nextStepsTools } from './tools/next_steps.js';
import { quoteTools } from './tools/quote.js';
import { readTools } from './tools/read.js';
import { writeTools } from './tools/write.js';
import { SF_TOOL_META } from './tool_meta.js';

/**
 * Salesforce connector for the service agents. `client` is a FakeSalesforce today and the HTTP one later;
 * both implement the same methods and receive the actor ({ org, user }) first.
 * Groups come from the tool's risk and name (tools/groups.js): reads -> sf-read, writes -> sf-write, assign_case and create_service_appointment -> sf-supervisor.
 */
export function createSalesforceConnector({ client, knowledge = null }) {
  const tools = [...readTools(client), ...nextStepsTools(client, { knowledge }), ...writeTools(client), ...quoteTools(client), ...(knowledge ? knowledgeTools({ client, knowledge }) : [])];
  // `meta` (what the tool touches) is only for the admin console; it does not change how the tool runs.
  return { name: 'salesforce', tools: tools.map((t) => ({ ...t, meta: SF_TOOL_META[t.name.replace(/^salesforce_/, '')] })) };
}
