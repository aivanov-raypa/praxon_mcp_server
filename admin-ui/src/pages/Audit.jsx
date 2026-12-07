import { useCallback, useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { formatTime } from '../format.js';
import { Button, Empty, Field, Input, Loading, PageHeader, Panel, Select } from '../ui.jsx';

const detail = ({ ts: _ts, event: _event, ...rest }) => rest;

export default function Audit() {
  const [filters, setFilters] = useState({ event: '', org: '', user: '', texto: '', desde: '', limit: '50' });
  const [events, setEvents] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  const search = useCallback(async (f) => {
    const params = { limit: f.limit };
    for (const k of ['event', 'org', 'user', 'texto']) if (f[k].trim()) params[k] = f[k].trim();
    if (f.desde) params.desde = new Date(f.desde).toISOString();
    setError('');
    setOpen(null);
    try {
      setEvents((await api.get('/audit', { params })).data.events);
    } catch (e) {
      setEvents([]);
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    search(filters);
  }, []);

  return (
    <>
      <PageHeader title="Auditoría">Todo lo que hace Praxon y todo lo que se hace en esta consola. Los más recientes primero. Consultar la auditoría también queda registrado.</PageHeader>
      <Panel className="mb-5">
        <form onSubmit={(e) => { e.preventDefault(); search(filters); }} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <Field label="Evento">{(id) => <Input id={id} value={filters.event} onChange={set('event')} placeholder="tool_call" />}</Field>
          <Field label="Org">{(id) => <Input id={id} value={filters.org} onChange={set('org')} />}</Field>
          <Field label="Usuario">{(id) => <Input id={id} value={filters.user} onChange={set('user')} placeholder="id de Salesforce" />}</Field>
          <Field label="Texto">{(id) => <Input id={id} value={filters.texto} onChange={set('texto')} placeholder="contiene…" />}</Field>
          <Field label="Desde">{(id) => <Input id={id} type="datetime-local" value={filters.desde} onChange={set('desde')} />}</Field>
          <Field label="Cantidad">
            {(id) => (
              <Select id={id} value={filters.limit} onChange={set('limit')}>
                {[50, 100, 200].map((n) => <option key={n} value={n}>{n} eventos</option>)}
              </Select>
            )}
          </Field>
          <div className="sm:col-span-2 lg:col-span-6">
            <Button type="submit" variant="primary" icon={Search}>Buscar</Button>
          </div>
        </form>
      </Panel>

      <Panel>
        {error && <p role="alert" className="mb-3 border-l-2 border-alert bg-alert/10 px-3 py-2 text-sm text-alert">{error}</p>}
        {events === null ? (
          <Loading label="Buscando" />
        ) : events.length === 0 && !error ? (
          <Empty title="Sin eventos">No hay eventos con estos filtros. Quita alguno o amplía la fecha.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted">
                <tr><th className="py-2 pr-4 font-medium">Fecha</th><th className="py-2 pr-4 font-medium">Evento</th><th className="py-2 font-medium">Detalle</th></tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr key={`${e.ts}-${i}`} className="border-t border-line/60 align-top">
                    <td className="py-2 pr-4 whitespace-nowrap text-muted">{formatTime(e.ts)}</td>
                    <td className="py-2 pr-4"><code className="font-mono text-accent">{e.event}</code></td>
                    <td className="py-2">
                      <details open={open === i} onToggle={(e) => setOpen(e.currentTarget.open ? i : (cur) => (cur === i ? null : cur))} className="max-w-xl">
                        <summary className="cursor-pointer list-none font-mono text-xs text-muted hover:text-ink"><span className="line-clamp-2 break-all">{JSON.stringify(detail(e))}</span></summary>
                        <pre className="mt-2 font-mono text-xs break-all whitespace-pre-wrap select-text">{JSON.stringify(detail(e), null, 2)}</pre>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
