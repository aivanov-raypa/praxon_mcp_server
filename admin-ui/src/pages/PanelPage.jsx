import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '../api.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Input, Loading, Modal, PageHeader, Panel, Pill, Select } from '../ui.jsx';

const TONE = { ok: 'on', aviso: 'warn', error: 'bad', info: 'off' };
const STATE_TEXT = { ok: 'Bien', aviso: 'Atención', error: 'Fallo', info: 'Info' };

/**
 * Generic renderer of the app's panels (Hoy, Memoria, Móviles); the shape is the one in src/server/panels.js:
 * filtros [{id, etiqueta, tipo, actual, opciones:[{valor, etiqueta}]}], secciones [{titulo, filas}], filas [{id, titulo, detalle, meta, estado, acciones}],
 * acciones [{id, etiqueta, peligro, confirmar, opciones}]. An action that asks for confirmation in the app asks here too.
 */
export default function PanelPage({ panel, title, intro }) {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({});
  const [ask, setAsk] = useState(null); // {fila, accion, valor}
  const load = useCallback(async (f) => {
    const params = { panel };
    for (const [k, v] of Object.entries(f)) if (v) params[`f.${k}`] = v;
    try {
      setData((await api.get('/panel', { params })).data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [panel]);
  useEffect(() => {
    setData(null);
    setFilters({});
    load({});
  }, [load]);

  async function run({ fila, accion, valor }) {
    try {
      const { data: r } = await api.post('/panel/action', { panel, accion: accion.id, id: fila.id, ...(valor !== undefined && { valor }) });
      if (r?.ok === false) toast.error(r.mensaje ?? 'No se ha podido hacer.');
      else toast.ok(r?.mensaje ?? 'Hecho.');
      load(filters);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  const request = (fila, accion, valor) => (accion.confirmar || accion.peligro ? setAsk({ fila, accion, valor }) : run({ fila, accion, valor }));
  const setFilter = (id, value) => {
    const next = { ...filters, [id]: value };
    setFilters(next);
    load(next);
  };

  if (error) return <Empty title={`No se puede cargar ${title}`}>{error}</Empty>;
  if (!data) return <Loading />;
  const sections = (data.secciones ?? []).filter((s) => s.filas?.length);
  return (
    <>
      <PageHeader title={title} status={data.resumen}>{intro}</PageHeader>
      {(data.filtros ?? []).length > 0 && (
        <div className="mb-5 flex flex-wrap gap-4">
          {data.filtros.map((f) => (
            <label key={f.id} className="text-sm">
              <span className="label mb-1 block">{f.etiqueta}</span>
              {f.tipo === 'texto' ? (
                <Input defaultValue={f.actual ?? ''} maxLength={80} onKeyDown={(e) => e.key === 'Enter' && setFilter(f.id, e.currentTarget.value.trim())} onBlur={(e) => e.currentTarget.value.trim() !== (filters[f.id] ?? f.actual ?? '') && setFilter(f.id, e.currentTarget.value.trim())} />
              ) : (
                <Select value={filters[f.id] ?? f.actual ?? ''} onChange={(e) => setFilter(f.id, e.target.value)}>
                  {(f.opciones ?? []).map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)}
                </Select>
              )}
            </label>
          ))}
        </div>
      )}
      {sections.length === 0 && <Empty title={data.vacio ?? 'No hay nada que mostrar'} />}
      <div className="space-y-5">
        {sections.map((s, i) => (
          <Panel key={i} title={s.titulo}>
            <ul className="divide-y divide-line">
              {s.filas.map((fila) => (
                <li key={fila.id ?? fila.titulo} className="flex flex-wrap items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{fila.titulo}</p>
                    {fila.detalle && <p className="text-xs text-muted">{fila.detalle}</p>}
                    {fila.meta && <p className="label mt-1">{fila.meta}</p>}
                  </div>
                  {fila.estado && <Pill tone={TONE[fila.estado] ?? 'off'}>{STATE_TEXT[fila.estado] ?? fila.estado}</Pill>}
                  {(fila.acciones ?? []).map((a) =>
                    a.opciones?.length ? (
                      <Select key={a.id} aria-label={`${a.etiqueta} de ${fila.titulo}`} className="!w-auto" value="" onChange={(e) => e.target.value && request(fila, a, e.target.value)}>
                        <option value="">{a.etiqueta}…</option>
                        {a.opciones.map((o) => <option key={o.valor} value={o.valor}>{o.etiqueta}</option>)}
                      </Select>
                    ) : (
                      <Button key={a.id} variant={a.peligro ? 'danger' : 'ghost'} aria-label={`${a.etiqueta} ${fila.titulo}`} onClick={() => request(fila, a)}>{a.etiqueta}</Button>
                    ),
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
      <Modal
        open={Boolean(ask)}
        title={ask?.accion.etiqueta ?? ''}
        onClose={() => setAsk(null)}
        actions={
          <>
            <Button data-close onClick={() => setAsk(null)}>Cancelar</Button>
            <Button variant={ask?.accion.peligro ? 'danger' : 'primary'} onClick={() => { const a = ask; setAsk(null); run(a); }}>{ask?.accion.etiqueta}</Button>
          </>
        }
      >
        {ask && <p>{typeof ask.accion.confirmar === 'string' ? ask.accion.confirmar : `¿Seguro? Esto se aplica a «${ask.fila.titulo}».`}</p>}
      </Modal>
    </>
  );
}
