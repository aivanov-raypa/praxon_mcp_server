/**
 * Grupos de herramientas. Cada persona tiene los grupos que MyRAYPA le concede (verifyDevice devuelve `groups`) y solo ve
 * y puede ejecutar las herramientas de esos grupos. MyRAYPA vuelve a comprobarlo en su API, esto es la primera barrera.
 *
 *  base     recordatorios, notas, hora, pantalla y deshacer: solo tocan datos propios de Praxon
 *  tickets  tickets, proyectos, roadmaps e informes (MyRAYPA los filtra por lo que cada persona puede ver)
 *  agentes  lanzar agentes de desarrollo y consultar código, commits y pull requests; también la administración de Praxon
 *           (notas permanentes y revisión automática, que son globales y no de cada persona)
 *  google   agenda y correo
 *  okr-consulta  consultar los objetivos trimestrales (OKR), propios y de su rama del organigrama; MyRAYPA lo deriva del acceso al módulo OKR
 *  okr-escritura crear, editar y gestionar OKR, hacer check-ins y marcar hitos (siempre con confirmación); derivado igual. Qué objetivos puede tocar lo decide MyRAYPA
 *
 * Lo que no esté en esta tabla se trata como `agentes` (el grupo más restringido): una herramienta nueva nunca queda abierta
 * a todos por olvido.
 */
export const GROUPS = ['base', 'tickets', 'agentes', 'google', 'okr-consulta', 'okr-escritura'];
export const BASE_ONLY = ['base', 'tickets'];
const FALLBACK_GROUP = 'agentes';

const AGENT_TOOLS = new Set(['lanzar_agente', 'estado_agente', 'cancelar_agente']);

const PRAXON_TOOLS = {
  hora_actual: 'base',
  // Las notas permanentes y la revisión automática son globales (no por persona): administración de Praxon, no de cualquier usuario.
  notas_guardadas: 'agentes',
  recordar_nota: 'agentes',
  olvidar_nota: 'agentes',
  mostrar_en_pantalla: 'base',
  crear_recordatorio: 'base',
  listar_recordatorios: 'base',
  cancelar_recordatorio: 'base',
  deshacer_ultimo_cambio: 'base',
  propuestas_pendientes: 'agentes',
  aplicar_propuesta: 'agentes',
  revisar_tickets: 'agentes',
  parche_pr: 'agentes',
};

/** Grupo al que pertenece una herramienta del registro ({ connector, name: 'conector_nombre' }). */
export function groupOf(tool) {
  const bare = String(tool?.name ?? '').slice(String(tool?.connector ?? '').length + 1);
  switch (tool?.connector) {
    case 'myraypa': return AGENT_TOOLS.has(bare) ? 'agentes' : 'tickets';
    case 'github': return 'agentes';
    case 'google': return 'google';
    case 'okr': return tool.risk === 'write' ? 'okr-escritura' : 'okr-consulta';
    case 'praxon': return PRAXON_TOOLS[bare] ?? FALLBACK_GROUP;
    default: return FALLBACK_GROUP;
  }
}

/** ¿Puede quien tiene `groups` usar la herramienta? Sin grupos (lista ausente) solo las de `base`. */
export function canUse(groups, tool) {
  const g = groupOf(tool);
  return g === 'base' || (Array.isArray(groups) && groups.includes(g));
}

/** Grupos válidos de una respuesta de MyRAYPA. Si no vienen (MyRAYPA antiguo) se aplica el mínimo, nunca todo. */
export function cleanGroups(input) {
  if (!Array.isArray(input)) return [...BASE_ONLY];
  return [...new Set(input.filter((g) => GROUPS.includes(g)))];
}

export const hasGroup = (identity, group) => Array.isArray(identity?.groups) && identity.groups.includes(group);
