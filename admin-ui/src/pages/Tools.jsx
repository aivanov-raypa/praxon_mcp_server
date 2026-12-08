import { useEffect, useId, useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Field, Loading, Modal, PageHeader, Pill, Select, Switch } from '../ui.jsx';

const RISK = { read: ['Lectura', 'on'], write: ['Escritura', 'warn'], local: ['Local', 'off'] };
/** Search ignores case and accents: "descripcion" finds "descripción". */
const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const GROUP_TEXT = {
  base: 'Disponible para todos',
  tickets: 'Usuarios de MyRAYPA',
  agentes: 'Solo quien lance agentes',
  google: 'Quien tenga Google conectado',
  'okr-consulta': 'Consulta de OKR',
  'okr-escritura': 'Escritura de OKR',
  'sf-read': 'Agentes de Salesforce con lectura',
  'sf-write': 'Agentes de Salesforce con escritura',
  'sf-supervisor': 'Solo supervisores de Salesforce',
};

function Chips({ items }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {items.map((x) => (
        <code key={x} className="rounded bg-raised px-1.5 py-0.5 font-mono text-xs">
          {x}
        </code>
      ))}
    </span>
  );
}

/** What a tool takes, touches and requires. Everything comes from the server (the tool's own schema and its declared metadata). */
function Detail({ tool }) {
  const d = tool.detail;
  if (!d) return null;
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-line/60 bg-ink/[0.03] p-3 text-sm">
      <p className="whitespace-pre-line text-muted">{tool.description}</p>
      <dl className="grid gap-x-4 gap-y-1.5 sm:grid-cols-[9rem_1fr]">
        <dt className="text-muted">Quién la usa</dt>
        <dd>
          {GROUP_TEXT[d.group] ?? d.group}
          {d.permission && <> · permission set <code className="font-mono">{d.permission}</code></>}
        </dd>
        <dt className="text-muted">Confirmación</dt>
        <dd>{d.confirms ? `Pide confirmación al usuario antes de ejecutarse${d.editable ? ' (puede corregir el contenido)' : ''}.` : 'Se ejecuta sin confirmar (solo lee).'}</dd>
        {d.via && (
          <>
            <dt className="text-muted">Cómo llega</dt>
            <dd>{d.via}</dd>
          </>
        )}
        {d.objects?.length > 0 && (
          <>
            <dt className="text-muted">Objetos</dt>
            <dd><Chips items={d.objects} /></dd>
          </>
        )}
        {d.writes?.length > 0 && (
          <>
            <dt className="text-warn">Campos que escribe</dt>
            <dd><Chips items={d.writes} /></dd>
          </>
        )}
        {d.note && (
          <>
            <dt className="text-muted">Límites</dt>
            <dd>{d.note}</dd>
          </>
        )}
      </dl>
      <div>
        <p className="label mb-1.5">Parámetros que rellena el modelo</p>
        {d.params.length === 0 ? (
          <p className="text-muted">Ninguno.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="text-xs text-muted">
                  <th className="py-1 pr-3 font-normal">Nombre</th>
                  <th className="py-1 pr-3 font-normal">Tipo</th>
                  <th className="py-1 pr-3 font-normal">Obligatorio</th>
                  <th className="py-1 font-normal">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/40 align-top">
                {d.params.map((p) => (
                  <tr key={p.name}>
                    <td className="py-1.5 pr-3"><code className="font-mono text-xs">{p.name}</code></td>
                    <td className="py-1.5 pr-3 whitespace-nowrap">{p.type}</td>
                    <td className="py-1.5 pr-3">{p.required ? 'Sí' : 'No'}</td>
                    <td className="py-1.5 text-muted">
                      {[p.description, p.limits, p.default !== undefined && `por defecto ${p.default}`].filter(Boolean).join(' · ')}
                      {p.options.length > 0 && <span className="mt-1 block"><Chips items={p.options} /></span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Group({ name, tools, open, onToggle, busy, onRequest }) {
  const id = useId();
  const [shown, setShown] = useState(() => new Set());
  const flip = (n) =>
    setShown((cur) => {
      const next = new Set(cur);
      if (!next.delete(n)) next.add(n);
      return next;
    });
  const active = tools.filter((t) => t.enabled).length;
  const writes = tools.filter((t) => t.risk === 'write').length;
  return (
    <section className="hud">
      <h2>
        <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={id} className="flex w-full items-center gap-3 px-5 py-4 text-left">
          <ChevronRight className={`size-4 shrink-0 text-muted transition-transform duration-200 ${open ? 'rotate-90' : ''}`} aria-hidden />
          <span className="label !text-ink">{name}</span>
          <span className="ml-auto flex items-center gap-2">
            {writes > 0 && <Pill tone="warn">{writes} de escritura</Pill>}
            <Pill tone={active === tools.length ? 'on' : 'off'}>
              {active}/{tools.length} activas
            </Pill>
          </span>
        </button>
      </h2>
      <div id={id} role="region" aria-label={name} aria-hidden={!open} inert={!open} className={`grid transition-[grid-template-rows] duration-200 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <div className="overflow-hidden">
          <ul className="divide-y divide-line/60 border-t border-line px-5">
            {tools.map((tool) => {
              const [label, tone] = RISK[tool.risk] ?? [tool.risk, 'off'];
              return (
                <li key={tool.name} className="flex items-start gap-4 py-3">
                  <div className="min-w-0 flex-1">
                    <button type="button" onClick={() => flip(tool.name)} aria-expanded={shown.has(tool.name)} className="flex w-full flex-wrap items-center gap-2 text-left">
                      <ChevronRight className={`size-3.5 shrink-0 text-muted transition-transform duration-200 ${shown.has(tool.name) ? 'rotate-90' : ''}`} aria-hidden />
                      <code className="font-mono text-sm">{tool.name}</code>
                      <Pill tone={tone}>{label}</Pill>
                    </button>
                    {shown.has(tool.name) ? <Detail tool={tool} /> : <p className="mt-0.5 line-clamp-2 pl-5.5 text-sm text-muted">{tool.description}</p>}
                  </div>
                  <span className="hidden w-24 pt-0.5 text-right text-sm text-muted sm:block">{tool.enabled ? 'Activa' : 'Desactivada'}</span>
                  <Switch checked={tool.enabled} label={tool.name} onChange={(v) => onRequest(tool, v)} disabled={busy} />
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </section>
  );
}

export default function Tools() {
  const toast = useToast();
  const [tools, setTools] = useState(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [risk, setRisk] = useState('');
  const [state, setState] = useState('');
  const [open, setOpen] = useState(() => new Set()); // every connector starts folded

  useEffect(() => {
    api.get('/tools').then((r) => setTools(r.data.tools), (e) => setError(errorMessage(e)));
  }, []);

  const filtering = Boolean(query.trim() || risk || state);
  const groups = useMemo(() => {
    const q = fold(query.trim());
    const by = {};
    for (const t of tools ?? []) {
      if (risk && t.risk !== risk) continue;
      if (state === 'on' && !t.enabled) continue;
      if (state === 'off' && t.enabled) continue;
      if (q && !fold(`${t.name} ${t.connector} ${t.description} ${(t.detail?.params ?? []).map((p) => p.name).join(' ')} ${(t.detail?.objects ?? []).join(' ')} ${(t.detail?.writes ?? []).join(' ')}`).includes(q)) continue;
      (by[t.connector] ??= []).push(t);
    }
    return Object.entries(by).sort(([a], [b]) => a.localeCompare(b));
  }, [tools, query, risk, state]);
  const shown = groups.reduce((n, [, list]) => n + list.length, 0);

  // A search or a filter opens the connectors that have matches, so the results are not hidden behind a fold.
  useEffect(() => {
    if (filtering) setOpen(new Set(groups.map(([name]) => name)));
  }, [query, risk, state]);

  const toggleGroup = (name) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const clear = () => {
    setQuery('');
    setRisk('');
    setState('');
  };

  async function apply(tool, enabled) {
    setBusy(true);
    try {
      await api.post('/tools/toggle', { name: tool.name, enabled });
      setTools((list) => list.map((t) => (t.name === tool.name ? { ...t, enabled } : t)));
      toast.ok(enabled ? `${tool.name} activada.` : `${tool.name} desactivada.`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      setPending(null);
    }
  }
  // Switching a tool that changes data back on asks first; switching anything off never does.
  const request = (tool, enabled) => (enabled && tool.risk === 'write' ? setPending(tool) : apply(tool, enabled));

  if (error) return <p role="alert" className="text-alert">{error}</p>;
  if (!tools) return <Loading />;
  return (
    <>
      <PageHeader title="Herramientas" status={`● ${tools.filter((t) => t.enabled).length} de ${tools.length} activas`}>Lo que Praxon puede hacer en cada sistema. Aquí solo puedes desactivar y volver a activar lo que ya existe: no se crean herramientas ni cambia su riesgo.</PageHeader>

      <div className="bubble mb-4 grid gap-3 p-4 sm:grid-cols-[1fr_9rem_9rem] lg:grid-cols-[1fr_10rem_10rem_auto]">
        <Field label="Buscar">
          {(id) => (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted" aria-hidden />
              <input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nombre, conector, campo u objeto" className="field pl-9" />
            </div>
          )}
        </Field>
        <Field label="Riesgo">
          {(id) => (
            <Select id={id} value={risk} onChange={(e) => setRisk(e.target.value)}>
              <option value="">Todos</option>
              <option value="read">Lectura</option>
              <option value="write">Escritura</option>
              <option value="local">Local</option>
            </Select>
          )}
        </Field>
        <Field label="Estado">
          {(id) => (
            <Select id={id} value={state} onChange={(e) => setState(e.target.value)}>
              <option value="">Todas</option>
              <option value="on">Activas</option>
              <option value="off">Desactivadas</option>
            </Select>
          )}
        </Field>
        <div className="flex items-end gap-2">
          <Button onClick={() => setOpen(new Set(groups.map(([name]) => name)))}>Expandir todo</Button>
          <Button onClick={() => setOpen(new Set())}>Colapsar todo</Button>
        </div>
      </div>
      <p className="label mb-3" role="status">
        {filtering ? `${shown} de ${tools.length} herramientas` : `${tools.length} herramientas en ${groups.length} ${groups.length === 1 ? 'conector' : 'conectores'}`}
      </p>

      {groups.length === 0 ? (
        <div className="bubble">
          <Empty title="Ninguna herramienta coincide">
            Prueba con otra búsqueda o quita los filtros.
          </Empty>
          <div className="flex justify-center pb-6">
            <Button onClick={clear}>Quitar filtros</Button>
          </div>
        </div>
      ) : (
        <div className="grid gap-3">
          {groups.map(([name, list]) => (
            <Group key={name} name={name} tools={list} open={open.has(name)} onToggle={() => toggleGroup(name)} busy={busy} onRequest={request} />
          ))}
        </div>
      )}

      <Modal open={Boolean(pending)} title="Activar herramienta de escritura" onClose={() => setPending(null)} actions={<><Button onClick={() => setPending(null)}>Cancelar</Button><Button variant="primary" busy={busy} onClick={() => apply(pending, true)}>Activar</Button></>}>
        Praxon podrá volver a usar <code className="font-mono text-ink">{pending?.name}</code>, que modifica datos.
      </Modal>
    </>
  );
}
