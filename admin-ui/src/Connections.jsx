import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from './api.js';
import { Panel } from './ui.jsx';

/**
 * One-line summary of Praxon's connections for Estado (GET /connections, the last reading; it never forces a new check).
 * The detail, the traffic and the switches live on the Mapa page: this only says whether something needs attention.
 */
const DOT = { ok: 'bg-ok', error: 'bg-alert', simulado: 'bg-warn', configurado: 'bg-muted', sin_configurar: 'bg-off' };

export default function ConnectionsPanel() {
  const [state, setState] = useState({ data: null, error: '' });
  useEffect(() => {
    let live = true;
    api.get('/connections').then(
      (r) => live && setState({ data: r.data, error: '' }),
      (e) => live && setState({ data: null, error: errorMessage(e) }),
    );
    return () => {
      live = false;
    };
  }, []);

  const items = state.data?.conexiones ?? [];
  const failing = items.filter((c) => c.estado === 'error');
  const online = items.filter((c) => c.estado === 'ok').length;

  return (
    <Panel title="Conexiones" tone={failing.length ? 'alert' : 'line'} className="mt-4">
      {!state.data && (state.error ? <p role="alert" className="text-sm text-alert">{state.error}</p> : <p className="text-sm text-muted">Cargando…</p>)}
      {state.data && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <span className="flex items-center gap-1" aria-hidden>
            {items.map((c) => (
              <span key={c.id} title={c.nombre} className={`size-2.5 rounded-full ${DOT[c.estado] ?? DOT.configurado}`} />
            ))}
          </span>
          <span role="status">
            {online} de {items.length} en línea
            {failing.length ? <span className="text-alert"> · {failing.length} con fallo ({failing.map((c) => c.nombre).join(', ')})</span> : ''}
          </span>
          <Link to="/mapa" className="ml-auto text-accent underline">
            Ver el mapa
          </Link>
        </div>
      )}
    </Panel>
  );
}
