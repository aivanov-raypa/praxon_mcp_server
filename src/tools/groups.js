/**
 * Tool groups. Each person has the groups MyRAYPA grants them (verifyDevice returns `groups`) and only sees
 * and can execute the tools of those groups. MyRAYPA checks it again in its API; this is the first barrier.
 *
 *  base     reminders, notes, time, screen and undo: they only touch Praxon's own data
 *  tickets  tickets, projects, roadmaps and reports (MyRAYPA filters them by what each person can see)
 *  agentes  launch development agents and query code, commits and pull requests; also Praxon administration
 *           (permanent notes and automatic review, which are global and not per person)
 *  google   calendar and mail
 *  okr-consulta  query quarterly objectives (OKR), their own and those of their branch of the org chart; MyRAYPA derives it from access to the OKR module
 *  okr-escritura create, edit and manage OKRs, do check-ins and mark milestones (always with confirmation); derived the same way. Which objectives they can touch is decided by MyRAYPA
 *
 * Anything not in this table is treated as `agentes` (the most restricted group): a new tool is never left open
 * to everyone by oversight.
 */
export const GROUPS = ['base', 'tickets', 'agentes', 'google', 'okr-consulta', 'okr-escritura'];
export const BASE_ONLY = ['base', 'tickets'];
const FALLBACK_GROUP = 'agentes';

/**
 * Salesforce: the org's custom permissions (Praxon_Read / Praxon_Write / Praxon_Supervisor) are translated into their own groups.
 * They are not in GROUPS on purpose: MyRAYPA can never grant them (cleanGroups would discard them). Each role includes the previous ones.
 */
export const SF_ROLE_GROUPS = {
  Praxon_Read: ['sf-read'],
  Praxon_Write: ['sf-read', 'sf-write'],
  Praxon_Supervisor: ['sf-read', 'sf-write', 'sf-supervisor'],
};
/**
 * What a Salesforce identity may use from the `base` group: only the time (reminders are a write channel an injected email could use without confirmation).
 * Showing things on the MyRAYPA screen or undoing MyRAYPA changes do not apply there.
 */
const SF_BASE_TOOLS = new Set(['hora_actual']);
/** Salesforce tools only a supervisor can use (by name without prefix). */
const SF_SUPERVISOR_TOOLS = new Set(['assign_case', 'create_service_appointment']);

/** Groups of a Salesforce identity from its roles. With no recognized role: empty list (not even `base`). */
export function groupsForRoles(roles) {
  const out = new Set();
  for (const r of Array.isArray(roles) ? roles : []) for (const g of SF_ROLE_GROUPS[r] ?? []) out.add(g);
  return out.size ? ['base', ...out] : [];
}

const AGENT_TOOLS = new Set(['lanzar_agente', 'estado_agente', 'cancelar_agente']);

const PRAXON_TOOLS = {
  hora_actual: 'base',
  // Permanent notes and automatic review are global (not per person): Praxon administration, not for just any user.
  notas_guardadas: 'agentes',
  recordar_nota: 'agentes',
  olvidar_nota: 'agentes',
  mostrar_en_pantalla: 'base',
  mostrar_bloques: 'base',
  crear_recordatorio: 'base',
  listar_recordatorios: 'base',
  cancelar_recordatorio: 'base',
  deshacer_ultimo_cambio: 'base',
  propuestas_pendientes: 'agentes',
  aplicar_propuesta: 'agentes',
  revisar_tickets: 'agentes',
  parche_pr: 'agentes',
};

/** Group a registry tool belongs to ({ connector, name: 'conector_nombre' }). */
export function groupOf(tool) {
  const bare = String(tool?.name ?? '').slice(String(tool?.connector ?? '').length + 1);
  switch (tool?.connector) {
    case 'myraypa': return AGENT_TOOLS.has(bare) ? 'agentes' : 'tickets';
    case 'github': return 'agentes';
    case 'google': return 'google';
    case 'okr': return tool.risk === 'write' ? 'okr-escritura' : 'okr-consulta';
    case 'praxon': return PRAXON_TOOLS[bare] ?? FALLBACK_GROUP;
    // Writing requires Praxon_Write even if the tool is declared otherwise; anything unknown, the highest level.
    case 'salesforce': return SF_SUPERVISOR_TOOLS.has(bare) ? 'sf-supervisor' : tool.risk === 'write' ? 'sf-write' : tool.risk === 'read' ? 'sf-read' : 'sf-supervisor';
    default: return FALLBACK_GROUP;
  }
}

/** Can whoever has `groups` use the tool? Without groups (absent list) only those of `base`. */
export function canUse(groups, tool) {
  const g = groupOf(tool);
  if (g === 'base') return !isSalesforce(groups) || SF_BASE_TOOLS.has(String(tool.name).slice(String(tool.connector).length + 1));
  return Array.isArray(groups) && groups.includes(g);
}

/** Groups of a Salesforce identity (sf-* groups are never granted by MyRAYPA). */
export const isSalesforce = (groups) => Array.isArray(groups) && groups.includes('sf-read');

/** Valid groups from a MyRAYPA response. If they are missing (old MyRAYPA) the minimum applies, never everything. */
export function cleanGroups(input) {
  if (!Array.isArray(input)) return [...BASE_ONLY];
  return [...new Set(input.filter((g) => GROUPS.includes(g)))];
}

export const hasGroup = (identity, group) => Array.isArray(identity?.groups) && identity.groups.includes(group);
