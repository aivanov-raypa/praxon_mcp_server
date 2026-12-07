import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, errorMessage } from './api.js';
import { Button, Loading, Panel, Pill } from './ui.jsx';

/**
 * State of Praxon's connections with the systems it works with (GET /connections). "Responde" means a real call was answered;
 * "Configurado" only means the credentials are there (the model, voice or Google are not called, to spend nothing and read nothing).
 */
const STATE = {
  ok: { label: 'Responde', tone: 'on', dot: 'bg-ok' },
  error: { label: 'Con fallo', tone: 'bad', dot: 'bg-alert' },
  simulado: { label: 'Simulado', tone: 'warn', dot: 'bg-warn' },
  configurado: { label: 'Configurado', tone: 'off', dot: 'bg-muted' },
  sin_configurar: { label: 'No configurado', tone: 'off', dot: 'bg-off' },
};
const clock = (iso) => new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export default function ConnectionsPanel() {
  const [state, setState] = useState({ data: null, error: '', busy: true });

  const load = useCallback((refresh = false) => {
    setState((s) => ({ ...s, busy: true }));
    return api.get('/connections', refresh ? { params: { refresh: 1 } } : undefined).then(
      (r) => setState({ data: r.data, error: '', busy: false }),
      (e) => setState((s) => ({ ...s, error: errorMessage(e), busy: false })),
    );
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const { data, error, busy } = state;
  const items = data?.conexiones ?? [];
  const failing = items.filter((c) => c.estado === 'error').length;

  return (
    <Panel
      title="Conexiones con sistemas"
      tone={failing ? 'alert' : 'line'}
      className="mt-4"
      action={
        <Button icon={RefreshCw} busy={busy} onClick={() => load(true)} aria-label="Comprobar ahora">
          Comprobar ahora
        </Button>
      }
    >
      {!data && (error ? <p role="alert" className="text-sm text-alert">{error}</p> : <Loading />)}
      {data && (
        <>
          <p className="mb-4 text-xs text-muted" role="status">
            {failing ? `${failing} con fallo. ` : ''}Comprobado a las {clock(data.comprobado)}. «Configurado» significa que las credenciales están, no que se haya hecho una llamada.
          </p>
          {error && <p role="alert" className="mb-3 text-sm text-alert">No se ha podido actualizar ({error}).</p>}
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => {
              const st = STATE[c.estado] ?? STATE.configurado;
              return (
                <li key={c.id} className="flex items-start gap-3 rounded-[3px] border border-line/70 bg-panel/50 p-3">
                  <span aria-hidden className={`mt-1.5 size-2 shrink-0 rounded-full ${st.dot}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{c.nombre}</span>
                      <Pill tone={st.tone}>{st.label}</Pill>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted">
                      {c.detalle}
                      {typeof c.ms === 'number' && <span className="ml-1 font-mono">· {c.ms} ms</span>}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Panel>
  );
}
