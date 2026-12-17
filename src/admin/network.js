/**
 * Data of the console's "Mapa" page: every connection Praxon has (the ways in, the systems it works with and its own services),
 * with its state, its traffic and its activity, built from what already exists: the connection check, the tool registry and the audit.
 * Nothing here calls an outside system. A connector added later (one with tools) shows up by itself.
 */

/** Windows the page offers. `bucketMs` is the width of each bar of the activity strip. */
export const WINDOWS = {
  '1h': { ms: 3_600_000, bucketMs: 300_000 },
  '24h': { ms: 86_400_000, bucketMs: 3_600_000 },
  '7d': { ms: 7 * 86_400_000, bucketMs: 21_600_000 },
  '30d': { ms: 30 * 86_400_000, bucketMs: 86_400_000 },
};
export const DEFAULT_WINDOW = '24h';

/** Praxon's own tools (reminders, memory, proposals, screen...) are the core, not a connection: never a node and never switched off. */
export const CORE = 'praxon';

/** Connections that are not a system Praxon calls: its own services. They have a state but no traffic figures. */
const SERVICES = new Set(['model', 'voice', 'database', 'rag', 'alerts']);
/** A connector with tools and no check of its own takes the state of the connection that carries it. */
const CARRIED_BY = { okr: 'myraypa' };
const NAMES = { okr: 'OKR (MyRAYPA)' };
/** Ways in to Praxon. Only what is known for sure is said: there are no traffic figures for them yet. */
const ENTRIES = [
  { id: 'lwc', nombre: 'Salesforce (LWC)', via: 'salesforce', detalle: 'Entra con un ticket firmado por Salesforce.' },
  { id: 'movil', nombre: 'App móvil', via: null, detalle: 'Dispositivos emparejados.' },
  { id: 'consola', nombre: 'Consola', via: 'ok', detalle: 'Esta consola de administración.' },
];

const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

/** Sums the per-tool figures of one connection and fills the activity strip so that every slice of the window has a bar. */
function merge(rows, { from, to, bucketMs }) {
  const total = { llamadas: 0, errores: 0, escrituras: 0, msTotal: 0, medidas: 0, ultima: null, usuarios: 0 };
  const slices = new Map();
  for (let t = Math.floor(from / bucketMs) * bucketMs; t <= to; t += bucketMs) slices.set(t, { t, llamadas: 0, errores: 0 });
  const tools = [];
  for (const r of rows) {
    total.llamadas += r.calls;
    total.errores += r.errors;
    total.escrituras += r.writes;
    total.msTotal += r.totalMs;
    total.medidas += r.timed;
    total.usuarios = Math.max(total.usuarios, r.users); // a lower bound: users are counted per tool
    if (r.last && (!total.ultima || r.last > total.ultima)) total.ultima = r.last;
    for (const b of r.buckets) {
      const s = slices.get(b.t);
      if (s) {
        s.llamadas += b.calls;
        s.errores += b.errors;
      }
    }
    tools.push({ herramienta: r.tool, llamadas: r.calls, errores: r.errors, escrituras: r.writes, usuarios: r.users, ultima: r.last, ms: r.timed ? Math.round(r.totalMs / r.timed) : null });
  }
  return {
    llamadas: total.llamadas,
    errores: total.errores,
    escrituras: total.escrituras,
    tasaError: total.llamadas ? total.errores / total.llamadas : 0,
    msMedio: total.medidas ? Math.round(total.msTotal / total.medidas) : null,
    ultima: total.ultima,
    serie: [...slices.values()],
    herramientas: tools.sort((a, b) => b.llamadas - a.llamadas),
  };
}

/** The tools of a connection, whatever its id: [] for an unknown one. */
export function toolsOf(registry, id) {
  return registry.connectors().find((c) => c.name === id)?.tools ?? [];
}

/**
 * @param conexiones result of connections.check().conexiones
 * @param registry   ToolRegistry (connectors, tools, what is switched off)
 * @param stats      audit.toolStats() rows
 */
export function buildMap({ conexiones = [], registry, stats = [], ventana = DEFAULT_WINDOW, now = Date.now(), pausa = null, budget = null }) {
  const id = WINDOWS[ventana] ? ventana : DEFAULT_WINDOW;
  const w = WINDOWS[id];
  const from = now - w.ms;
  const checks = new Map(conexiones.map((c) => [c.id, c]));
  const connectors = new Map(registry.connectors().filter((c) => c.name !== CORE).map((c) => [c.name, c.tools]));
  const statsByTool = new Map(stats.map((r) => [r.tool, r]));

  const systemIds = [...conexiones.map((c) => c.id), ...[...connectors.keys()].filter((n) => !checks.has(n))];
  const nodes = systemIds.map((nid) => {
    const check = checks.get(nid) ?? checks.get(CARRIED_BY[nid]);
    const tools = connectors.get(nid) ?? null;
    const off = tools ? registry.isConnectorDisabled(nid) : false;
    const node = {
      id: nid,
      nombre: checks.get(nid)?.nombre ?? NAMES[nid] ?? cap(nid),
      tipo: SERVICES.has(nid) ? 'servicio' : 'sistema',
      estado: off ? 'desactivada' : (check?.estado ?? 'configurado'),
      detalle: off ? 'Desactivada desde la consola: Praxon no usa ninguna de sus herramientas.' : (check?.detalle ?? `Conector con ${tools?.length ?? 0} herramientas.`),
      ...(typeof check?.ms === 'number' && !off && { ms: check.ms }),
      conmutable: Boolean(tools),
      activa: tools ? !off : null,
    };
    if (tools) {
      node.catalogo = tools.map((t) => ({ nombre: t.name, riesgo: t.risk, activa: !registry.isDisabled(t.name) }));
      node.herramientas = {
        total: tools.length,
        activas: tools.filter((t) => !registry.isDisabled(t.name)).length,
        escritura: tools.filter((t) => t.risk === 'write').length,
      };
      node.trafico = merge(tools.map((t) => statsByTool.get(t.name)).filter(Boolean), { from, to: now, bucketMs: w.bucketMs });
    }
    return node;
  });

  const own = toolsOf(registry, CORE);
  const all_ = registry.list();
  const nucleo = {
    pausa,
    presupuesto: budget ? { pct: budget.pct, nivel: budget.nivel, gastoEur: budget.gastoEur, topeEur: budget.topeEur } : null,
    herramientas: { total: all_.length, activas: all_.filter((t) => !registry.isDisabled(t.name)).length, propias: own.length },
    trafico: merge(own.map((t) => statsByTool.get(t.name)).filter(Boolean), { from, to: now, bucketMs: w.bucketMs }),
  };

  const entradas = ENTRIES.map(({ id: eid, nombre, via, detalle }) => {
    const carrier = via === 'ok' ? { estado: 'ok' } : via ? checks.get(via) : null;
    return { id: eid, nombre, tipo: 'entrada', estado: carrier?.estado ?? 'sin_datos', detalle, conmutable: false, activa: null };
  });

  const all = [...entradas, ...nodes];
  const enlaces = all.map((n) => ({
    id: n.id,
    de: n.tipo === 'entrada' ? n.id : 'praxon',
    a: n.tipo === 'entrada' ? 'praxon' : n.id,
    llamadas: n.trafico?.llamadas ?? 0,
    errores: n.trafico?.errores ?? 0,
    activo: n.estado !== 'desactivada' && n.estado !== 'sin_configurar',
  }));
  const sums = nodes.reduce(
    (a, n) => ({ llamadas: a.llamadas + (n.trafico?.llamadas ?? 0), errores: a.errores + (n.trafico?.errores ?? 0), escrituras: a.escrituras + (n.trafico?.escrituras ?? 0) }),
    { llamadas: 0, errores: 0, escrituras: 0 },
  );
  return {
    generado: new Date(now).toISOString(),
    ventana: { id, desde: new Date(from).toISOString(), bucketMs: w.bucketMs },
    nucleo,
    nodos: all,
    enlaces,
    resumen: { ...sums, conexiones: nodes.length, conFallo: nodes.filter((n) => n.estado === 'error').length, desactivadas: nodes.filter((n) => n.estado === 'desactivada').length },
  };
}
