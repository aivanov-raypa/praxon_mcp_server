import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, X } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { formatTime } from '../format.js';
import { useToast } from '../toast.jsx';
import { W, WINDOW_LABELS, ago, count, fit, layout, percent, OFFLINE_TAG, reach, route, stateOf, strokeFor } from '../mapLayout.js';
import { ScanBar } from '../hud.jsx';
import { Button, Empty, Loading, Modal, Panel, Pill, Switch } from '../ui.jsx';

/** Strip of bars: one per time slice of the window. */
function Activity({ serie }) {
  const max = Math.max(1, ...serie.map((s) => s.llamadas));
  const w = 100 / Math.max(1, serie.length);
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="h-12 w-full" role="img" aria-label="Actividad en el periodo">
      {serie.map((s, i) => {
        const h = s.llamadas ? Math.max(1.5, (s.llamadas / max) * 22) : 0.6;
        const bad = s.errores ? Math.max(1, (s.errores / max) * 22) : 0;
        return (
          <g key={s.t}>
            <rect x={i * w + w * 0.1} y={24 - h} width={w * 0.8} height={h} fill={s.llamadas ? '#e8e4da' : '#2e2e31'} opacity={s.llamadas ? 0.8 : 1} />
            {bad > 0 && <rect x={i * w + w * 0.1} y={24 - bad} width={w * 0.8} height={bad} fill="#c46a5e" />}
          </g>
        );
      })}
    </svg>
  );
}

function Stat({ label, value }) {
  return (
    <div>
      <dt className="label">{label}</dt>
      <dd className="font-mono text-lg">{value}</dd>
    </div>
  );
}

/** A small strip of bars inside a card: the activity of the period. */
function Spark({ serie, x, y, w, h }) {
  const max = Math.max(1, ...serie.map((s) => s.llamadas));
  const bw = w / serie.length;
  return (
    <g aria-hidden>
      <line x1={x} x2={x + w} y1={y + h} y2={y + h} stroke="#2e2e31" />
      {serie.map((s, i) => {
        const bh = s.llamadas ? Math.max(2, (s.llamadas / max) * h) : 0;
        return bh ? <rect key={s.t} x={x + i * bw + 0.5} y={y + h - bh} width={Math.max(1, bw - 1)} height={bh} fill={s.errores ? '#c46a5e' : '#e8e4da'} opacity={0.75} /> : null;
      })}
    </g>
  );
}

/** L-shaped corner marks of a HUD panel. */
function Brackets({ w, h, color, len = 10, sw = 1.5 }) {
  return (
    <path
      d={`M0,${len} V0 H${len} M${w - len},0 H${w} V${len} M${w},${h - len} V${h} H${w - len} M${len},${h} H0 V${h - len}`}
      fill="none"
      stroke={color}
      strokeWidth={sw}
    />
  );
}

/** True when the person asked the system for less motion: nothing travels along the links then. */
function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches));
  useEffect(() => {
    const m = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!m) return undefined;
    const on = () => setReduced(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return reduced;
}

function Card({ n, r, selected, onSelect, share }) {
  const st = stateOf(n.estado);
  const off = n.estado === 'desactivada';
  const t = n.trafico;
  const pick = () => onSelect(n.id);
  const small = r.h < 90;
  const rc = reach(n.estado);
  const lit = selected ? '#e8e4da' : st.color;
  const bad = n.estado === 'error' || (t && t.errores > 0);
  return (
    <g
      transform={`translate(${r.x},${r.y})`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`${n.nombre}: ${st.label}${t ? `, ${t.llamadas} llamadas` : ''}`}
      onClick={pick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick())}
      className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-accent"
      filter={selected ? 'url(#map-glow)' : undefined}
    >
      <rect width={r.w} height={r.h} fill="url(#map-card)" stroke={selected ? '#e8e4da' : rc === 'on' ? '#9db59a' : '#2e2e31'} strokeOpacity={rc === 'on' && !selected ? 0.55 : 1} strokeWidth={1} strokeDasharray={rc === 'off' ? '5 4' : undefined} />
      <rect y={0} width={r.w} height={18} fill={st.color} opacity={rc === 'on' ? 0.16 : 0.08} />
      {rc === 'off' && <rect width={r.w} height={r.h} fill={n.estado === 'error' ? 'url(#map-hatch-bad)' : 'url(#map-hatch-off)'} />}
      {rc === 'on' && <rect y={r.h - 2} width={r.w} height={2} fill="#9db59a" opacity={0.7} />}
      <Brackets w={r.w} h={r.h} color={lit} />
      <circle cx={r.w - 14} cy={11} r={3.2} fill={st.color} className={bad && !off ? 'map-blink' : undefined} />
      <text x={12} y={13} fontSize="9.5" fill={st.color} letterSpacing="1.2" fontFamily="ui-monospace, monospace">
        {st.label.toUpperCase()}
        {typeof n.ms === 'number' ? ` · ${n.ms} MS` : ''}
      </text>
      <text x={12} y={36} fontSize="14" fill={rc === 'off' ? '#8a877f' : '#e8e4da'}>
        {fit(n.nombre, small ? 22 : 25)}
      </text>
      {n.herramientas && (
        <text x={12} y={52} fontSize="10.5" fill="#8a877f">
          {n.herramientas.activas}/{n.herramientas.total} herramientas
          {n.herramientas.escritura ? ` · ${n.herramientas.escritura} escriben` : ''}
        </text>
      )}
      {!t && (
        <text x={12} y={small ? 54 : 52} fontSize="10.5" fill="#8a877f">
          {fit(n.detalle, small ? 30 : 34)}
        </text>
      )}
      {t && (
        <>
          <text x={12} y={68} fontSize="11" fill="#e8e4da" fontFamily="ui-monospace, monospace">
            {count(t.llamadas)}
            <tspan fill="#8a877f"> llam.</tspan>
            {t.errores ? <tspan fill="#c46a5e"> · {percent(t.tasaError)} err</tspan> : null}
            {t.ultima ? <tspan fill="#8a877f"> · {ago(t.ultima)}</tspan> : null}
          </text>
          <Spark serie={t.serie} x={12} y={76} w={r.w - 24} h={14} />
          {/* share of all the traffic of the period */}
          <rect x={12} y={r.h - 7} width={r.w - 24} height={2} fill="#1a1a1d" />
          <rect x={12} y={r.h - 7} width={Math.max(share > 0 ? 2 : 0, (r.w - 24) * share)} height={2} fill={st.color} />
        </>
      )}
      {rc === 'off' && (
        <g transform={`translate(${r.w - 12},${r.h - 12})`}>
          <rect x={-(OFFLINE_TAG[n.estado].length * 6.2 + 16)} y={-14} width={OFFLINE_TAG[n.estado].length * 6.2 + 16} height={18} fill="#0c0c0e" stroke={st.color} />
          <text x={-8} y={-1} textAnchor="end" fontSize="9.5" letterSpacing="1" fill={n.estado === 'error' ? '#c46a5e' : '#8a877f'} fontFamily="ui-monospace, monospace">
            {OFFLINE_TAG[n.estado]}
          </text>
        </g>
      )}
    </g>
  );
}

const budgetText = (b) => (b ? `Presupuesto al ${Math.round(b.pct)} %: ${Number(b.gastoEur).toFixed(2).replace('.', ',')} de ${Number(b.topeEur).toFixed(0)} €` : 'Presupuesto sin datos');
const CORE_BLOCKS = [
  { title: 'Orquestador', text: () => 'Conversa con el modelo y decide qué herramienta usar' },
  { title: 'Herramientas', text: (d) => `${d.nucleo.herramientas.activas} activas de ${d.nucleo.herramientas.total} registradas${d.resumen.desactivadas ? ` · ${d.resumen.desactivadas} conexión(es) desactivada(s)` : ''}` },
  { title: 'Herramientas propias', text: (d) => `${d.nucleo.herramientas.propias} herramientas · ${count(d.nucleo.trafico.llamadas)} llamadas · recordatorios, memoria, propuestas` },
  { title: 'Controles', text: (d) => (d.nucleo.pausa ? (d.nucleo.pausa.activa ? 'EN PAUSA: no hace ningún cambio' : 'Sin pausa · confirmación humana en cada escritura') : 'Pausa no disponible') },
  { title: 'Presupuesto', text: (d) => budgetText(d.nucleo.presupuesto), alert: (d) => d.nucleo.presupuesto && d.nucleo.presupuesto.nivel !== 'ok' },
  { title: 'Auditoría', text: (d) => `${count(d.resumen.llamadas)} llamadas y ${count(d.resumen.escrituras)} escrituras en el periodo` },
];

function Core({ core, data, selected, onSelect, reduced }) {
  const pick = () => onSelect('praxon');
  const paused = data.nucleo.pausa?.activa;
  const cx = core.w / 2;
  return (
    <g
      transform={`translate(${core.x},${core.y})`}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`Praxon, el núcleo${paused ? ', en pausa' : ''}`}
      onClick={pick}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick())}
      className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-accent"
    >
      <rect width={core.w} height={core.h} fill="url(#map-core)" stroke={selected ? '#e8e4da' : paused ? '#c46a5e' : '#3a3a3e'} strokeWidth={selected ? 1.5 : 1} />
      {/* concentric rings and a sweep, behind the blocks */}
      <g transform={`translate(${cx},${core.h / 2})`} opacity={0.5} aria-hidden>
        <circle r={150} fill="none" stroke="#2e2e31" />
        <circle r={110} fill="none" stroke="#2e2e31" strokeDasharray="1 7" />
        <circle r={70} fill="none" stroke="#2e2e31" />
        <g>
          <path d="M0,0 L150,0 A150,150 0 0 0 129.9,-75 Z" fill="url(#map-sweep)" />
          {!reduced && <animateTransform attributeName="transform" type="rotate" from="0" to="360" dur="9s" repeatCount="indefinite" />}
        </g>
        <g stroke="#3a3a3e">
          {Array.from({ length: 36 }, (_, i) => (
            <line key={i} x1={150} x2={i % 3 === 0 ? 140 : 145} y1={0} y2={0} transform={`rotate(${i * 10})`} />
          ))}
        </g>
      </g>
      <Brackets w={core.w} h={core.h} color={selected ? '#e8e4da' : paused ? '#c46a5e' : '#8a877f'} len={18} sw={2} />
      <text x={22} y={32} fontSize="19" letterSpacing="5" fill="#e8e4da" filter="url(#map-glow)">
        PRAXON
      </text>
      <text x={core.w - 22} y={30} textAnchor="end" fontSize="9.5" letterSpacing="1.5" fill={paused ? '#c46a5e' : '#9db59a'} fontFamily="ui-monospace, monospace">
        {paused ? 'EN PAUSA' : 'OPERATIVO'}
      </text>
      <text x={core.w - 22} y={44} textAnchor="end" fontSize="9.5" letterSpacing="1.5" fill="#8a877f" fontFamily="ui-monospace, monospace">
        NÚCLEO
      </text>
      {CORE_BLOCKS.map((b, i) => {
        const h = Math.min(46, (core.h - 62) / CORE_BLOCKS.length - 6);
        const y = 54 + i * (h + 6);
        const warn = b.alert?.(data) || (b.title === 'Controles' && paused);
        return (
          <g key={b.title} transform={`translate(22,${y})`}>
            <rect width={core.w - 44} height={h} fill="#141416" fillOpacity={0.92} stroke={warn ? '#c46a5e' : '#2e2e31'} />
            <rect width={3} height={h} fill={warn ? '#c46a5e' : '#9db59a'} opacity={0.8} />
            <text x={16} y={h / 2 - 3} fontSize="12.5" fill="#e8e4da">
              {b.title}
            </text>
            <text x={16} y={h / 2 + 13} fontSize="10.5" fill={warn ? '#c46a5e' : '#8a877f'}>
              {fit(b.text(data), 60)}
            </text>
            <text x={core.w - 58} y={h / 2 + 4} textAnchor="end" fontSize="9" fill="#55534f" fontFamily="ui-monospace, monospace">
              {String(i + 1).padStart(2, '0')}
            </text>
          </g>
        );
      })}
    </g>
  );
}

/** "· 3/5 EN LÍNEA" next to the title of the lane that holds connections that can be down. */
function frameCount(id, data) {
  const tipo = { sistemas: 'sistema', servicios: 'servicio' }[id];
  if (!tipo) return '';
  const list = data.nodos.filter((n) => n.tipo === tipo);
  return list.length ? `  ·  ${list.filter((n) => reach(n.estado) === 'on').length}/${list.length} EN LÍNEA` : '';
}

/** Live readout above the map: what matters at a glance. */
function Telemetry({ data, ventana, now }) {
  const r = data.resumen;
  const c = data.nucleo;
  const rate = r.llamadas ? r.errores / r.llamadas : 0;
  const tile = (label, value, tone = '') => (
    <div className="flex items-baseline justify-between gap-2 border-l border-line/70 pl-3 lg:block">
      <dt className="label">{label}</dt>
      <dd className={`font-mono text-sm tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
  return (
    <dl className="hud mb-3 grid grid-cols-3 gap-x-3 gap-y-2 px-3 py-2 lg:grid-cols-6">
      {tile('Sistema', c.pausa?.activa ? 'EN PAUSA' : 'OPERATIVO', c.pausa?.activa ? 'text-alert' : 'text-ok')}
      {tile('Llamadas', count(r.llamadas))}
      {tile('Errores', `${count(r.errores)} · ${percent(rate)}`, r.errores ? 'text-warn' : '')}
      {tile('Escrituras', count(r.escrituras))}
      {tile('En línea', `${data.nodos.filter((n) => n.tipo !== 'entrada' && reach(n.estado) === 'on').length}/${r.conexiones}`, r.conFallo ? 'text-alert' : '')}
      {tile(WINDOW_LABELS[ventana], formatTime(now).slice(-8))}
    </dl>
  );
}

function Detail({ node, ventana, onToggle, busy }) {
  const [events, setEvents] = useState({ items: [], error: '' });
  const st = stateOf(node.estado);
  const t = node.trafico;
  useEffect(() => {
    let live = true;
    setEvents({ items: [], error: '' });
    if (!t) return undefined;
    api.get(`/map/${encodeURIComponent(node.id)}/events`, { params: { ventana } }).then(
      (r) => live && setEvents({ items: r.data.eventos, error: '' }),
      (e) => live && setEvents({ items: [], error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, [node.id, ventana, t?.llamadas]);

  return (
    <Panel title={node.nombre} className="animate-rise">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Pill tone={st.tone}>{st.label}</Pill>
        {typeof node.ms === 'number' && <span className="font-mono text-xs text-muted">{node.ms} ms</span>}
      </div>
      <p className="mb-4 text-sm text-muted">{node.detalle}</p>

      {node.conmutable && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-[3px] border border-line/70 p-3">
          <div className="text-sm">
            <p>{node.activa ? 'Conexión activa' : 'Conexión desactivada'}</p>
            <p className="text-xs text-muted">
              {node.herramientas.activas} de {node.herramientas.total} herramientas activas
              {node.herramientas.escritura ? `, ${node.herramientas.escritura} de escritura` : ''}.
            </p>
          </div>
          <Switch checked={node.activa} disabled={busy} onChange={(v) => onToggle(node, v)} label={`${node.activa ? 'Desactivar' : 'Activar'} ${node.nombre}`} />
        </div>
      )}
      {!node.conmutable && node.tipo !== 'entrada' && <p className="mb-4 text-xs text-muted">Esta conexión se gestiona por configuración del servidor, no desde la consola. No hay cifras de tráfico propias.</p>}
      {node.tipo === 'entrada' && <p className="mb-4 text-xs text-muted">Todavía no se registran cifras de tráfico de esta entrada.</p>}

      {t && (
        <>
          <dl className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Llamadas" value={count(t.llamadas)} />
            <Stat label="Errores" value={`${count(t.errores)} · ${percent(t.tasaError)}`} />
            <Stat label="Escrituras" value={count(t.escrituras)} />
            <Stat label="Latencia media" value={t.msMedio === null ? '—' : `${t.msMedio} ms`} />
            <Stat label="Última" value={t.ultima ? formatTime(t.ultima) : '—'} />
          </dl>
          <Activity serie={t.serie} />
          <h3 className="label mt-4 mb-2">Herramientas</h3>
          <ul className="space-y-1.5 text-xs">
            {(node.catalogo ?? []).map((c) => {
              const u = t.herramientas.find((h) => h.herramienta === c.nombre);
              return (
                <li key={c.nombre} className="rounded-[3px] border border-line/60 px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <code className={`truncate font-mono ${c.activa ? '' : 'text-muted line-through'}`}>{c.nombre}</code>
                    <span className="flex shrink-0 gap-1.5">
                      {c.riesgo === 'write' && <Pill tone="warn">Escritura</Pill>}
                      {!c.activa && <Pill tone="off">Apagada</Pill>}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted">
                    {u ? `${count(u.llamadas)} llamadas${u.errores ? ` · ${u.errores} con error` : ''}${u.ms === null ? '' : ` · ${u.ms} ms`} · ${u.usuarios} ${u.usuarios === 1 ? 'usuario' : 'usuarios'} · ${ago(u.ultima)}` : 'Sin llamadas en el periodo'}
                  </p>
                </li>
              );
            })}
          </ul>
          <h3 className="label mt-4 mb-2">Actividad reciente</h3>
          {events.error && <p role="alert" className="text-xs text-alert">{events.error}</p>}
          {!events.error && events.items.length === 0 && <p className="text-xs text-muted">Sin actividad en este periodo.</p>}
          <ul className="space-y-1 text-xs">
            {events.items.map((e, i) => (
              <li key={`${e.ts}-${i}`} className="flex flex-wrap justify-between gap-x-3">
                <span className={e.ok === false ? 'text-alert' : ''}>
                  <code className="font-mono">{e.tool}</code> {e.ok === false ? '· con error' : ''}
                </span>
                <span className="text-muted">
                  {e.user ?? ''} {formatTime(e.ts)}
                </span>
              </li>
            ))}
          </ul>
          <Link to="/auditoria" className="mt-3 inline-block text-xs text-accent underline">
            Ver toda la auditoría
          </Link>
        </>
      )}
    </Panel>
  );
}

export default function MapPage() {
  const toast = useToast();
  const [ventana, setVentana] = useState('24h');
  const [state, setState] = useState({ data: null, error: '', busy: true });
  const [selected, setSelected] = useState(null); // nothing is open until a node is chosen
  const [confirm, setConfirm] = useState(null);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!selected || confirm) return undefined;
    const onKey = (e) => e.key === 'Escape' && setSelected(null);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selected, confirm]);
  const [toggling, setToggling] = useState(false);

  const seq = useRef(0);
  const load = useCallback(
    (refresh = false) => {
      const mine = ++seq.current; // an older answer must not overwrite a newer one (quick period changes)
      setState((s) => ({ ...s, busy: true }));
      return api.get('/map', { params: { ventana, ...(refresh && { refresh: 1 }) } }).then(
        (r) => mine === seq.current && setState({ data: r.data, error: '', busy: false }),
        (e) => mine === seq.current && setState((s) => ({ ...s, error: errorMessage(e), busy: false })),
      );
    },
    [ventana],
  );
  useEffect(() => {
    load();
  }, [load]);

  const data = state.data;
  const geo = useMemo(() => (data ? layout(data.nodos) : null), [data]);
  const links = data?.enlaces ?? [];
  const node = data?.nodos.find((n) => n.id === selected);

  const apply = async () => {
    const { n, enabled } = confirm;
    setToggling(true);
    try {
      await api.post('/map/connection', { id: n.id, enabled });
      toast.ok(enabled ? `${n.nombre} activada.` : `${n.nombre} desactivada.`);
      setConfirm(null);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setToggling(false);
    }
  };

  return (
    <div className={`transition-[padding] duration-200 ${selected ? 'xl:pr-[27rem]' : ''}`}>
      <header className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 animate-rise">
        <div className="mr-auto min-w-0">
          <p className="label mark">Trazado</p>
          <h1 className="font-display text-xl font-light tracking-wide md:text-2xl">Mapa de conexiones</h1>
        </div>
        <div role="group" aria-label="Periodo" className="flex overflow-hidden rounded-[3px] border border-line">
          {Object.entries(WINDOW_LABELS).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={ventana === id} onClick={() => setVentana(id)} className={`px-3 py-1.5 text-xs ${ventana === id ? 'bg-accent text-deep' : 'text-muted hover:text-ink'}`}>
              {label}
            </button>
          ))}
        </div>
        <Button icon={RefreshCw} busy={state.busy} onClick={() => load(true)} aria-label="Comprobar ahora" title="Comprobar ahora">
          Comprobar
        </Button>
      </header>

      {!data && (state.error ? <p role="alert" className="text-sm text-alert">{state.error}</p> : <Loading />)}
      {data && data.nodos.length === 0 && <Empty title="Sin conexiones">Aún no hay conexiones configuradas.</Empty>}
      {data && <Telemetry data={data} ventana={data.ventana.id} now={data.generado} />}
      {data && (
        <ul className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted" aria-label="Leyenda">
          <li className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full bg-ok" />En línea</li>
          <li className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 rounded-full bg-muted" />Configurada o simulada, sin comprobar</li>
          <li className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 border border-dashed border-alert bg-alert/25" />Sin conexión (con fallo)</li>
          <li className="flex items-center gap-1.5"><span aria-hidden className="size-2.5 border border-dashed border-muted bg-muted/20" />Desactivada o no configurada</li>
        </ul>
      )}
      {data && (
        <div>
          {state.error && <p role="alert" className="text-sm text-alert xl:col-span-2">No se ha podido actualizar ({state.error}).</p>}
          <div className="hud backdrop-grid relative overflow-x-auto p-2">
            <ScanBar active={state.busy} className="absolute inset-x-2 top-0" />
            <svg viewBox={`0 0 ${W} ${geo.height}`} className="mx-auto h-auto w-full min-w-[640px] max-w-[1120px]" role="group" aria-label="Mapa de conexiones de Praxon">
              <defs>
                <marker id="map-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0,1 L9,5 L0,9 z" fill="#8a877f" />
                </marker>
                <filter id="map-glow" x="-30%" y="-30%" width="160%" height="160%">
                  <feGaussianBlur stdDeviation="3" result="b" />
                  <feMerge>
                    <feMergeNode in="b" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
                <pattern id="map-hatch-bad" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <line x1="0" y1="0" x2="0" y2="8" stroke="#c46a5e" strokeWidth="2" opacity="0.22" />
                </pattern>
                <pattern id="map-hatch-off" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <line x1="0" y1="0" x2="0" y2="8" stroke="#8a877f" strokeWidth="2" opacity="0.16" />
                </pattern>
                <linearGradient id="map-card" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#18181b" />
                  <stop offset="1" stopColor="#111113" />
                </linearGradient>
                <radialGradient id="map-core" cx="50%" cy="50%" r="70%">
                  <stop offset="0" stopColor="#17171a" />
                  <stop offset="1" stopColor="#0e0e10" />
                </radialGradient>
                <linearGradient id="map-sweep" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#9db59a" stopOpacity="0" />
                  <stop offset="1" stopColor="#9db59a" stopOpacity="0.28" />
                </linearGradient>
              </defs>
              {geo.frames.map((f) => (
                <g key={f.id} aria-hidden>
                  <g transform={`translate(${f.x},${f.y})`}>
                    <Brackets w={f.w} h={f.h} color="#3a3a3e" len={14} />
                    <line x1={16} x2={f.w - 16} y1={34} y2={34} stroke="#2e2e31" />
                    {Array.from({ length: Math.floor((f.w - 32) / 12) }, (_, i) => (
                      <line key={i} x1={16 + i * 12} x2={16 + i * 12} y1={34} y2={i % 5 === 0 ? 40 : 37} stroke="#3a3a3e" />
                    ))}
                    <text x={16} y={24} fontSize="10" letterSpacing="2" fill="#8a877f" fontFamily="ui-monospace, monospace">
                      {f.title.toUpperCase()}{frameCount(f.id, data)}
                    </text>
                  </g>
                </g>
              ))}
              <g fill="none">
                {data.nodos.map((n) => {
                  const l = links.find((x) => x.id === n.id);
                  const r = geo.rects[n.id];
                  if (!l || !r) return null;
                  const rt = route(n.tipo, r, geo.core);
                  const color = n.estado === 'error' ? '#c46a5e' : !l.activo ? '#55534f' : l.errores ? '#c46a5e' : n.estado === 'ok' ? '#9db59a' : '#3a3a3e';
                  const hot = !selected || selected === n.id || selected === 'praxon';
                  const down = reach(n.estado) === 'off';
                  const label = down ? '' : n.trafico ? `${count(l.llamadas)}${l.errores ? ` · ${count(l.errores)}!` : ''}` : '';
                  const packets = l.activo && l.llamadas > 0 && !reduced ? Math.min(5, 1 + Math.floor(Math.log10(l.llamadas + 1) * 1.4)) : 0;
                  const dur = Math.max(2.2, 6 - Math.log10(l.llamadas + 1));
                                    return (
                    <g key={n.id} opacity={hot ? 1 : 0.5}>
                      {hot && l.llamadas > 0 && <path d={rt.d} stroke={color} strokeWidth={strokeFor(l.llamadas) + 5} opacity={0.12} />}
                      <path d={rt.d} stroke={color} strokeWidth={strokeFor(l.llamadas)} strokeDasharray={down ? '3 5' : undefined} markerEnd={l.activo && !down ? 'url(#map-arrow)' : undefined} />
                      {Array.from({ length: packets }, (_, i) => (
                        <circle key={i} r={2.6} fill="#e8e4da" filter="url(#map-glow)">
                          <animateMotion dur={`${dur}s`} begin={`${(i * dur) / packets}s`} repeatCount="indefinite" path={rt.d} />
                        </circle>
                      ))}
                      {down && (
                        <g transform={`translate(${rt.mid.x},${rt.mid.y})`}>
                          <circle r={9} fill="#0c0c0e" stroke={color} />
                          <path d="M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" stroke={color} strokeWidth={1.6} />
                        </g>
                      )}
                      {label && (
                        <g transform={`translate(${rt.mid.x},${rt.mid.y})`}>
                          <rect x={-(label.length * 3.4 + 10)} y={-9} width={label.length * 6.8 + 20} height={18} fill="#0c0c0e" stroke={color} strokeOpacity={0.6} />
                          <text textAnchor="middle" y={4} fontSize="10.5" fill="#e8e4da" fontFamily="ui-monospace, monospace">
                            {label}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                })}
              </g>
              <Core core={geo.core} data={data} selected={selected === 'praxon'} onSelect={setSelected} reduced={reduced} />
              {data.nodos.map((n) => (geo.rects[n.id] ? <Card key={n.id} n={n} r={geo.rects[n.id]} selected={selected === n.id} onSelect={setSelected} share={data.resumen.llamadas ? (n.trafico?.llamadas ?? 0) / data.resumen.llamadas : 0} /> : null))}
            </svg>
          </div>
          {selected && (selected === 'praxon' || node) && (
            <aside role="complementary" aria-label="Detalle de la conexión" className="fixed inset-y-0 right-0 z-30 w-full max-w-[26rem] overflow-y-auto border-l border-line bg-deep/95 p-4 shadow-2xl backdrop-blur-sm animate-rise">
              <button type="button" onClick={() => setSelected(null)} aria-label="Cerrar detalle" className="mb-2 ml-auto flex items-center gap-1 text-xs text-muted hover:text-ink">
                Cerrar <X className="size-4" />
              </button>
              {selected === 'praxon' ? (
                <Panel title="Praxon">
                  <p className="text-sm text-muted">El núcleo reúne el orquestador, las herramientas, los controles y la auditoría. Elige una conexión del mapa para ver su detalle.</p>
                  <dl className="mt-4 grid grid-cols-2 gap-3">
                    <Stat label="Conexiones" value={data.resumen.conexiones} />
                    <Stat label="Herramientas activas" value={`${data.nucleo.herramientas.activas} de ${data.nucleo.herramientas.total}`} />
                    <Stat label="Llamadas" value={count(data.resumen.llamadas)} />
                    <Stat label="Errores" value={count(data.resumen.errores)} />
                    <Stat label="Escrituras" value={count(data.resumen.escrituras)} />
                  </dl>
                  <Link to="/" className="mt-4 inline-block text-xs text-accent underline">
                    Pausa y presupuesto, en Estado
                  </Link>
                </Panel>
              ) : (
                <Detail node={node} ventana={data.ventana.id} busy={toggling} onToggle={(n, enabled) => setConfirm({ n, enabled })} />
              )}
            </aside>
          )}
        </div>
      )}

      <Modal
        open={Boolean(confirm)}
        title={confirm?.enabled ? `Activar ${confirm.n.nombre}` : `Desactivar ${confirm?.n.nombre ?? ''}`}
        onClose={() => !toggling && setConfirm(null)}
        actions={
          <>
            <Button onClick={() => setConfirm(null)} disabled={toggling}>
              Cancelar
            </Button>
            <Button variant={confirm?.enabled ? 'primary' : 'warn'} busy={toggling} onClick={apply}>
              {confirm?.enabled ? 'Activar' : 'Desactivar'}
            </Button>
          </>
        }
      >
        {confirm?.enabled
          ? 'Praxon volverá a usar las herramientas de esta conexión que estén activas. El interruptor de cada herramienta se queda como estaba.'
          : 'Praxon dejará de usar todas las herramientas de esta conexión, también las que estén a medias de una conversación. Queda registrado en la auditoría con tu nombre.'}
      </Modal>
    </div>
  );
}
