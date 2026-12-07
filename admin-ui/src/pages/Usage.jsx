import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { Button, Empty, Loading, PageHeader, Panel, Pill } from '../ui.jsx';

const n = (v) => Number(v ?? 0).toLocaleString('es-ES');
const usd = (v, currency = 'USD') => new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(Number(v ?? 0));
const TONE = { ok: 'on', error: 'bad', sin_configurar: 'off' };

function Provider({ title, p, children }) {
  return (
    <Panel title={title} action={<Pill tone={TONE[p?.estado] ?? 'warn'}>{p?.estado === 'ok' ? 'Al día' : p?.estado === 'sin_configurar' ? 'Sin configurar' : 'Error'}</Pill>}>
      {p?.estado === 'ok' ? children : <p className="text-sm text-muted">{p?.mensaje ?? 'No disponible.'}</p>}
    </Panel>
  );
}

/** Consumption: what Praxon itself has used (model, voice) and what the providers report. */
export default function Usage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (refresh) => {
    setBusy(true);
    try {
      setData((await api.get('/usage', { params: refresh ? { refresh: 1 } : {} })).data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    load(false);
  }, [load]);
  if (error) return <Empty title="No se puede cargar el consumo">{error}</Empty>;
  if (!data) return <Loading />;
  const t = data.praxon.totales;
  const max = Math.max(1, ...data.praxon.serie.map((d) => d.input + d.output));
  return (
    <>
      <PageHeader title="Consumos" status={`Últimos ${data.praxon.dias} días`}>
        Lo que Praxon ha gastado en el modelo y en la voz, y lo que informan los proveedores.
      </PageHeader>
      <div className="mb-5"><Button icon={RefreshCw} busy={busy} onClick={() => load(true)}>Actualizar</Button></div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Modelo (Praxon)">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="label">Llamadas</dt><dd>{n(t.calls)}</dd></div>
            <div><dt className="label">Tokens de entrada</dt><dd>{n(t.input)}</dd></div>
            <div><dt className="label">Tokens de salida</dt><dd>{n(t.output)}</dd></div>
            <div><dt className="label">Caché leída</dt><dd>{n(t.cacheRead)}</dd></div>
          </dl>
          <div className="mt-4 flex h-20 items-end gap-1" role="img" aria-label="Tokens por día">
            {data.praxon.serie.map((d) => (
              <div key={d.fecha} title={`${d.fecha}: ${n(d.input + d.output)} tokens`} className="min-h-px flex-1 bg-accent/70" style={{ height: `${((d.input + d.output) / max) * 100}%` }} />
            ))}
          </div>
          {data.praxon.modelos.length > 0 && (
            <ul className="mt-4 space-y-1 text-sm text-muted">
              {data.praxon.modelos.map((m) => <li key={m.modelo}>{m.modelo}: {n(m.input + m.output)} tokens en {n(m.calls)} llamadas</li>)}
            </ul>
          )}
        </Panel>
        <Panel title="Voz (Praxon)">
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="label">Caracteres sintetizados</dt><dd>{n(t.ttsChars)}</dd></div>
            <div><dt className="label">Segundos transcritos</dt><dd>{n(t.sttSeconds)}</dd></div>
          </dl>
        </Panel>
        <Provider title="Anthropic" p={data.anthropic}>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="label">Mes</dt><dd>{data.anthropic.mes}</dd></div>
            <div><dt className="label">Gasto del mes</dt><dd>{usd(data.anthropic.gastoMes, data.anthropic.moneda)}</dd></div>
          </dl>
          {(data.anthropic.modelos ?? []).length > 0 && (
            <ul className="mt-4 space-y-1 text-sm text-muted">
              {data.anthropic.modelos.map((m) => <li key={m.modelo}>{m.modelo}: {n((m.input ?? 0) + (m.output ?? 0))} tokens</li>)}
            </ul>
          )}
        </Provider>
        <Provider title="ElevenLabs" p={data.elevenlabs}>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="label">Plan</dt><dd>{data.elevenlabs.plan} ({data.elevenlabs.estadoPlan})</dd></div>
            <div><dt className="label">Caracteres usados</dt><dd>{n(data.elevenlabs.usados)} de {n(data.elevenlabs.limite)}</dd></div>
            {data.elevenlabs.reinicio && <div><dt className="label">Se reinicia</dt><dd>{new Date(data.elevenlabs.reinicio).toLocaleDateString('es-ES')}</dd></div>}
          </dl>
          {data.elevenlabs.limite > 0 && (
            <div className="mt-4 h-1.5 bg-line" role="img" aria-label={`${Math.round((data.elevenlabs.usados / data.elevenlabs.limite) * 100)} % del límite usado`}>
              <div className="h-full bg-accent/70" style={{ width: `${Math.min(100, (data.elevenlabs.usados / data.elevenlabs.limite) * 100)}%` }} />
            </div>
          )}
        </Provider>
        <Provider title="GitHub" p={data.github}>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="label">Organización</dt><dd>{data.github.organizacion}</dd></div>
            <div><dt className="label">Mes</dt><dd>{data.github.mes}</dd></div>
            <div><dt className="label">Minutos de Actions</dt><dd>{n(data.github.minutosActions)}</dd></div>
            <div><dt className="label">Coste bruto / facturado</dt><dd>{usd(data.github.totalBruto)} / {usd(data.github.totalFacturado)}</dd></div>
          </dl>
          {(data.github.items ?? []).length > 0 && (
            <ul className="mt-4 space-y-1 text-sm text-muted">
              {data.github.items.map((i) => <li key={`${i.producto}|${i.sku}`}>{i.producto} · {i.sku}: {n(i.cantidad)} {i.unidad} ({usd(i.bruto)})</li>)}
            </ul>
          )}
        </Provider>
      </div>
    </>
  );
}
