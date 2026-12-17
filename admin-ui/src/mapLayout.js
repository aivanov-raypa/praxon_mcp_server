/** Geometry and look of the connection map: an architecture diagram in lanes. Pure functions, so the page stays small and this is testable. */
export const W = 1040;

/** State → label, pill tone and stroke colour (the console's own palette). */
export const STATE = {
  ok: { label: 'Responde', tone: 'on', color: '#9db59a' },
  error: { label: 'Con fallo', tone: 'bad', color: '#c46a5e' },
  simulado: { label: 'Simulado', tone: 'warn', color: '#c9a66b' },
  configurado: { label: 'Configurado', tone: 'off', color: '#8a877f' },
  sin_configurar: { label: 'No configurado', tone: 'off', color: '#55534f' },
  desactivada: { label: 'Desactivada', tone: 'off', color: '#55534f' },
  sin_datos: { label: 'Sin datos', tone: 'off', color: '#55534f' },
};
export const stateOf = (estado) => STATE[estado] ?? STATE.configurado;

const TOP = 40;
const LANES = {
  entradas: { x: 8, w: 204 },
  nucleo: { x: 292, w: 372 },
  sistemas: { x: 744, w: 288 },
};
const CARD = { entrada: { w: 176, h: 64, pitch: 74 }, sistema: { w: 256, h: 96, pitch: 106 }, servicio: { w: 176, h: 62, gap: 12 } };

/**
 * Places everything. Returns { rects: {id: {x,y,w,h}}, core: {x,y,w,h}, frames: [{id,title,x,y,w,h}], height }.
 * Ways in are on the left, systems on the right, the core in the middle and Praxon's own services in a band underneath.
 */
export function layout(nodos) {
  const by = (tipo) => nodos.filter((n) => n.tipo === tipo);
  const [ent, sis, srv] = [by('entrada'), by('sistema'), by('servicio')];
  const entH = ent.length * CARD.entrada.pitch - 16;
  const sisH = sis.length * CARD.sistema.pitch - 16;
  const body = Math.max(330, sisH + 62, entH + 62);
  const rects = {};

  const entY = TOP + 46 + (body - 46 - entH) / 2;
  ent.forEach((n, i) => (rects[n.id] = { x: LANES.entradas.x + 14, y: entY + i * CARD.entrada.pitch, ...pick(CARD.entrada) }));
  sis.forEach((n, i) => (rects[n.id] = { x: LANES.sistemas.x + 16, y: TOP + 46 + i * CARD.sistema.pitch, ...pick(CARD.sistema) }));

  const core = { x: LANES.nucleo.x, y: TOP, w: LANES.nucleo.w, h: body };
  const bandY = TOP + body + 34;
  const per = CARD.servicio.w + CARD.servicio.gap;
  const startX = (W - (srv.length * per - CARD.servicio.gap)) / 2;
  srv.forEach((n, i) => (rects[n.id] = { x: startX + i * per, y: bandY + 46, ...pick(CARD.servicio) }));

  const frames = [
    { id: 'entradas', title: 'Entradas', ...LANES.entradas, x: LANES.entradas.x, y: TOP, h: body },
    { id: 'sistemas', title: 'Sistemas con los que trabaja', ...LANES.sistemas, x: LANES.sistemas.x, y: TOP, h: body },
  ];
  if (srv.length) frames.push({ id: 'servicios', title: 'Servicios propios', x: startX - 16, y: bandY, w: srv.length * per - CARD.servicio.gap + 32, h: CARD.servicio.h + 62 });
  const height = (srv.length ? bandY + CARD.servicio.h + 62 : TOP + body) + 10;
  return { rects, core, frames, height };
}
const pick = ({ w, h }) => ({ w, h });

/** Elbow path from a node to the core (or back), with its midpoint for the label. `from` is true when Praxon is the origin. */
export function route(tipo, r, core) {
  if (tipo === 'entrada') {
    const y1 = r.y + r.h / 2;
    const y2 = clamp(y1, core.y + 60, core.y + core.h - 30);
    const x1 = r.x + r.w;
    const x2 = core.x;
    const mx = (x1 + x2) / 2;
    return { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, mid: { x: mx, y: (y1 + y2) / 2 } };
  }
  if (tipo === 'sistema') {
    const y2 = r.y + r.h / 2;
    const y1 = clamp(y2, core.y + 60, core.y + core.h - 30);
    const x1 = core.x + core.w;
    const x2 = r.x;
    const mx = (x1 + x2) / 2;
    return { d: `M${x1},${y1} H${mx} V${y2} H${x2}`, mid: { x: mx, y: (y1 + y2) / 2 } };
  }
  const cx = r.x + r.w / 2;
  const x1 = clamp(cx, core.x + 40, core.x + core.w - 40);
  const y1 = core.y + core.h;
  const y2 = r.y;
  const my = (y1 + y2) / 2;
  return { d: `M${x1},${y1} V${my} H${cx} V${y2}`, mid: { x: cx, y: my } };
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Stroke width of a link: grows with the logarithm of its calls, from 1.5 to 7 px; no traffic is a thin line. */
export const strokeFor = (calls) => (calls > 0 ? Math.min(7, 2 + Math.log10(calls + 1) * 1.6) : 1.5);

export const WINDOW_LABELS = { '1h': 'Última hora', '24h': '24 horas', '7d': '7 días', '30d': '30 días' };

export const percent = (x) => `${(x * 100).toFixed(x > 0 && x < 0.1 ? 1 : 0).replace('.', ',')} %`;
export const count = (n) => Number(n ?? 0).toLocaleString('es-ES');
/** Shortens a label so that it fits a card (the full name stays in the aria-label). */
export const fit = (text, max) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));

/** "hace 5 min": how long ago something happened, as a person says it. */
export function ago(iso, now = Date.now()) {
  const at = Date.parse(iso);
  if (!iso || Number.isNaN(at)) return '—';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return 'hace un momento';
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
}

/** How reachable a connection is: 'on' answers, 'off' is down, switched off or not set up, 'unknown' is only configured or simulated. */
export const reach = (estado) => (estado === 'ok' ? 'on' : estado === 'error' || estado === 'desactivada' || estado === 'sin_configurar' ? 'off' : 'unknown');
/** The word that says it on the card. */
export const OFFLINE_TAG = { error: 'SIN CONEXIÓN', desactivada: 'DESACTIVADA', sin_configurar: 'NO CONFIGURADO' };
