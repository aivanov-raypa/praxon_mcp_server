import { useCallback, useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { formatTime } from '../format.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Loading, PageHeader, Panel, Pill } from '../ui.jsx';

const TONE = { pendiente: 'warn', aplicada: 'on', descartada: 'off', error: 'bad' };

/** Automatic review: proposals Praxon makes on tickets, to approve or discard one by one or by ticket. */
export default function Work() {
  const toast = useToast();
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setView((await api.get('/proposals')).data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function run() {
    setBusy(true);
    try {
      setView((await api.post('/proposals/run', {})).data);
      toast.ok('Revisión hecha.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function decide(briefingId, actionId, accepted) {
    try {
      const { data } = await api.post('/proposals/decision', { briefingId, actionId, accepted });
      if (data.view) setView(data.view);
      if (data.ok === false) toast.error(data.mensaje ?? 'No se ha podido hacer.');
      else toast.ok(accepted ? 'Propuesta aprobada.' : 'Propuesta descartada.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (error) return <Empty title="No se puede cargar la revisión">{error}</Empty>;
  if (!view) return <Loading />;
  return (
    <>
      <PageHeader title="Trabajo" status={`${view.pendientes} pendientes`}>
        Praxon revisa los tickets y propone acciones. Nada se aplica hasta que lo apruebes. Sin MyRAYPA conectado no habrá tickets que revisar.
      </PageHeader>
      <div className="mb-5"><Button icon={Play} variant="primary" busy={busy || view.running} onClick={run}>Hacer revisión ahora</Button></div>
      {view.briefings.length === 0 && <Empty title="Aún no hay revisiones" />}
      <div className="space-y-5">
        {view.briefings.map((b) => (
          <Panel key={b.id} title={`${formatTime(b.createdAt)} · ${b.trigger}`}>
            {b.resumen && <p className="mb-3 text-sm text-muted">{b.resumen}</p>}
            <ul className="divide-y divide-line">
              {b.acciones.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">{a.resumen}</p>
                    {a.motivo && <p className="text-xs text-muted">{a.motivo}</p>}
                    {a.ticket && <p className="label mt-1">{a.ticket}</p>}
                    {a.mensaje && <p className="text-xs text-warn">{a.mensaje}</p>}
                  </div>
                  <Pill tone={TONE[a.estado] ?? 'off'}>{a.estado}</Pill>
                  {a.estado === 'pendiente' && (
                    <>
                      <Button variant="primary" onClick={() => decide(b.id, a.id, true)}>Aprobar</Button>
                      <Button onClick={() => decide(b.id, a.id, false)}>Descartar</Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </Panel>
        ))}
      </div>
    </>
  );
}
