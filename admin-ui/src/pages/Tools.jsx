import { useEffect, useId, useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Field, Loading, Modal, PageHeader, Pill, Select, Switch } from '../ui.jsx';

const RISK = { read: ['Lectura', 'on'], write: ['Escritura', 'warn'], local: ['Local', 'off'] };
/** Search ignores case and accents: "descripcion" finds "descripción". */
const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function Group({ name, tools, open, onToggle, busy, onRequest }) {
  const id = useId();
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
                <li key={tool.name} className="flex items-center gap-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2">
                      <code className="font-mono text-sm">{tool.name}</code>
                      <Pill tone={tone}>{label}</Pill>
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted">{tool.description}</p>
                  </div>
                  <span className="hidden w-24 text-right text-sm text-muted sm:block">{tool.enabled ? 'Activa' : 'Desactivada'}</span>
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
      if (q && !fold(`${t.name} ${t.connector} ${t.description}`).includes(q)) continue;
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
              <input id={id} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Nombre, conector o descripción" className="field pl-9" />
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
