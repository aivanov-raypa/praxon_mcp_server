import { useState } from 'react';
import { Pause, Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, errorMessage } from '../api.js';
import { duration, eur, formatTime } from '../format.js';
import Gauge from '../Gauge.jsx';
import ConnectionsPanel from '../Connections.jsx';
import { Orb, ScanBar } from '../hud.jsx';
import { useStatus } from '../status.jsx';
import { useToast } from '../toast.jsx';
import { Button, Loading, Modal, PageHeader, Panel, Pill } from '../ui.jsx';

const LEVEL = { normal: 'Normal', aviso: 'Cerca del tope', recorte: 'Uso reducido', corte: 'Tope alcanzado' };
const BUDGET_TONE = { normal: 'accent', aviso: 'warn', recorte: 'warn', corte: 'alert' };
const PILL_TONE = { accent: 'on', warn: 'warn', alert: 'bad' };
const clock = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

/** Large numeric reading with its label underneath (Hud.readout in the app). */
function Stat({ label, value }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="label !text-[0.625rem] !tracking-[0.14em]">{label}</dt>
      <dd className="font-mono text-[1.375rem] leading-tight">{value}</dd>
    </div>
  );
}

export default function Dashboard() {
  const toast = useToast();
  const { data, error, at, reload } = useStatus();
  // What the administrator asked for is frozen when the dialog opens: a refresh must not turn "Pausar" into "Reanudar" under their cursor.
  const [target, setTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  async function change() {
    const on = target;
    setBusy(true);
    try {
      await api.post('/pause', { on });
      toast.ok(on ? 'Praxon pausado.' : 'Praxon reanudado.');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      setTarget(null);
      reload(); // always redraw from the real state: someone else may have changed it
    }
  }

  if (!data) return error ? <p role="alert" className="text-alert">{error}</p> : <Loading />;
  const { pause, budget: b, tools } = data;
  const paused = Boolean(pause);
  const tone = BUDGET_TONE[b?.nivel] ?? 'accent';
  const orbMode = error ? 'offline' : paused ? 'paused' : b?.nivel === 'corte' ? 'alert' : 'wake';

  return (
    <>
      <PageHeader title="Estado" status={`● Actualizado ${clock(at)}`} />
      {error && (
        <p role="alert" className="bubble mb-5 !border-l-alert bg-alert/10 px-3 py-2 text-sm text-alert">
          No se puede actualizar el estado ({error}). Lo que ves es de las {new Date(at).toLocaleTimeString('es-ES')}.
        </p>
      )}
      <div className="grid gap-4 xl:grid-cols-3">
        <Panel tone={paused ? 'warn' : 'line'} title="Interruptor de emergencia" className="xl:col-span-2">
          <div className="flex h-full flex-col items-center gap-6 sm:flex-row sm:gap-10">
            <Orb mode={orbMode} className="size-40 shrink-0 sm:size-48 xl:size-56" label={paused ? 'Praxon en pausa' : 'Praxon en marcha'} />
            <div className="min-w-0">
              <p className="mb-1 font-display text-3xl font-light">{paused ? 'En pausa' : 'En marcha'}</p>
              <p className="mb-5 max-w-xl text-sm leading-relaxed text-muted">
                {paused ? `${pause.desde ? `Desde ${formatTime(pause.desde)}` : 'Desde hace un tiempo'} por ${pause.por ?? 'desconocido'}${pause.motivo ? `. Motivo: ${pause.motivo}` : ''}. Praxon sigue respondiendo, pero no modifica nada.` : 'Praxon responde y puede hacer cambios con el permiso de cada agente.'}
              </p>
              <Button variant={paused ? 'primary' : 'warn'} icon={paused ? Play : Pause} onClick={() => setTarget(!paused)}>
                {paused ? 'Reanudar Praxon' : 'Pausar Praxon'}
              </Button>
            </div>
          </div>
        </Panel>

        <Panel title="Gasto de IA de hoy" action={b && <Pill tone={PILL_TONE[tone]}>{LEVEL[b.nivel] ?? b.nivel ?? 'Normal'}</Pill>}>
          {b ? (
            <Gauge value={b.gastoEur} max={b.topeEur} label={eur(b.gastoEur)} caption={b.topeEur ? `de ${eur(b.topeEur)} (${Math.round(b.pct ?? 0)} %)` : 'sin tope diario'} />
          ) : (
            <p className="text-sm text-muted">El control de gasto no está activo en este servidor.</p>
          )}
        </Panel>

        <Panel title="Herramientas" action={<Link to="/herramientas" className="text-xs text-accent underline">Gestionar</Link>}>
          <p className="font-mono text-2xl">
            {tools.total - tools.disabled}
            <span className="text-base text-muted"> activas de {tools.total}</span>
          </p>
          {tools.disabled > 0 && <p className="mt-1 text-xs text-warn">{tools.disabled} desactivadas</p>}
        </Panel>

        <Panel title="Ritmo del modelo">
          {b ? (
            <>
              <ScanBar active={(b.llamadas?.minuto ?? 0) > 0} className="mb-5" />
              <dl className="grid grid-cols-2 gap-6">
                <Stat label="Llamadas al modelo en el último minuto" value={b.llamadas?.minuto ?? '–'} />
                <Stat label="Llamadas en la última hora" value={b.llamadas?.hora ?? '–'} />
              </dl>
            </>
          ) : (
            <p className="text-sm text-muted">El control de gasto no está activo en este servidor.</p>
          )}
        </Panel>

        <Panel title="Servidor">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5">
            <Stat label="Activo desde hace" value={Number.isFinite(data.uptimeSeconds) ? duration(data.uptimeSeconds) : '–'} />
            <Stat label="Última lectura" value={clock(at)} />
            <Stat label="Arrancó" value={Number.isFinite(data.uptimeSeconds) ? new Date(at - data.uptimeSeconds * 1000).toLocaleString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '–'} />
          </dl>
        </Panel>
      </div>

      <ConnectionsPanel />

      <Modal
        open={target !== null}
        title={target ? 'Pausar Praxon' : 'Reanudar Praxon'}
        onClose={() => setTarget(null)}
        actions={
          <>
            <Button onClick={() => setTarget(null)}>Cancelar</Button>
            <Button variant={target ? 'warn' : 'primary'} busy={busy} onClick={change}>
              {target ? 'Pausar' : 'Reanudar'}
            </Button>
          </>
        }
      >
        {target ? 'Praxon no hará ningún cambio hasta que lo reanudes. Las consultas siguen funcionando.' : 'Praxon volverá a poder modificar datos en Salesforce.'}
      </Modal>
    </>
  );
}
