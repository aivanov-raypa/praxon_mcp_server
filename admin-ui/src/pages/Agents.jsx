import { useCallback, useEffect, useState } from 'react';
import { GitMerge, RefreshCw } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { formatTime } from '../format.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Field, Input, Loading, Modal, PageHeader, Panel, Pill } from '../ui.jsx';

const STATE_TONE = { pendiente_revision: 'warn', fallido: 'bad', completado: 'on', fusionado: 'on', cancelado: 'off' };
const label = (s) => String(s ?? '').replaceAll('_', ' ');

/** Development agents: open runs with their pull request, history, diff, and the controlled merge (reviewed SHA + typed PR number). */
export default function Agents() {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [diff, setDiff] = useState(null);
  const [merge, setMerge] = useState(null); // {run, typed}
  const [changes, setChanges] = useState(null); // {run, text}
  const [cancel, setCancel] = useState(null); // {run, close}

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [a, h] = await Promise.all([api.get('/agents'), api.get('/agents/history', { params: { limit: 30 } })]);
      setData(a.data);
      setHistory(h.data.items ?? h.data ?? []);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function showDiff(run) {
    try {
      setDiff((await api.get('/agents/diff', { params: { runId: run.runId } })).data);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }
  async function call(path, body, ok) {
    try {
      const { data: r } = await api.post(path, body);
      if (r?.ok === false) toast.error(r.error ?? 'No se ha podido hacer.');
      else toast.ok(ok);
      load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (error) return <Empty title="No se pueden cargar los agentes">{error}</Empty>;
  if (!data) return <Loading />;
  const items = data.items ?? [];
  return (
    <>
      <PageHeader title="Agentes" status={`${items.length} abiertos`}>
        Agentes de desarrollo que trabajan los tickets. Aquí revisas su pull request y decides: fusionar, pedir cambios o cancelar. Mientras MyRAYPA no esté conectado, esta lista estará vacía.
      </PageHeader>
      <div className="mb-5"><Button icon={RefreshCw} busy={busy} onClick={load}>Actualizar</Button></div>
      <Panel title="Abiertos" className="mb-5">
        {items.length === 0 ? <p className="text-sm text-muted">No hay agentes trabajando ahora.</p> : (
          <ul className="divide-y divide-line">
            {items.map((run) => (
              <li key={run.runId} className="py-4">
                <div className="flex flex-wrap items-center gap-3">
                  <p className="min-w-0 flex-1 text-sm">{run.ticket ?? run.ticketId} <span className="text-muted">· {run.repo}</span></p>
                  <Pill tone={STATE_TONE[run.estado] ?? 'off'}>{label(run.estado)}</Pill>
                  {run.pr && <Pill tone={run.fusionable ? 'on' : 'warn'}>{run.fusionable ? 'Se puede fusionar' : 'No se puede fusionar'}</Pill>}
                </div>
                {run.bloqueo && <p className="mt-1 text-xs text-warn">{run.bloqueo}</p>}
                {run.pr && (
                  <>
                    <p className="mt-1 text-xs text-muted">
                      PR #{run.pr.numero} · {run.pr.archivos} archivos · +{run.pr.adiciones} −{run.pr.borrados}
                      {run.checks && ` · checks: ${run.checks.fallando} fallan, ${run.checks.pendientes} en curso`}
                    </p>
                    {!run.fusionable && run.motivo && <p className="mt-1 text-xs text-warn">{run.motivo}</p>}
                  </>
                )}
                <div className="mt-3 flex flex-wrap gap-3">
                  {run.pr && <Button onClick={() => showDiff(run)}>Ver cambios</Button>}
                  {run.pr && run.fusionable && data.canMerge && <Button variant="primary" icon={GitMerge} onClick={() => setMerge({ run, typed: '' })}>Fusionar</Button>}
                  {run.pr && data.canRequestChanges && <Button onClick={() => setChanges({ run, text: '' })}>Pedir cambios</Button>}
                  {data.canCancel && <Button variant="danger" onClick={() => setCancel({ run, close: false })}>Cancelar agente</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="Historial">
        {history.length === 0 ? <p className="text-sm text-muted">Todavía no hay historial.</p> : (
          <ul className="divide-y divide-line text-sm">
            {history.map((h) => (
              <li key={h.runId} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate">{h.ticket ?? h.ticketId}</span>
                <Pill tone={STATE_TONE[h.estado] ?? 'off'}>{label(h.estado)}</Pill>
                {/^https:\/\/github\.com\//.test(h.prUrl ?? '') && <a href={h.prUrl} target="_blank" rel="noreferrer" className="text-accent underline">PR #{h.prNumero}</a>}
                <span className="text-xs text-muted">{h.actualizado ? formatTime(h.actualizado) : ''}</span>
                {h.motivo && <span className="w-full text-xs text-warn">{h.motivo}</span>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Modal open={Boolean(diff)} title="Cambios del pull request" onClose={() => setDiff(null)} actions={<Button data-close onClick={() => setDiff(null)}>Cerrar</Button>}>
        {diff && (diff.error ? <p className="text-alert">{diff.error}</p> : (
          <ul className="max-h-96 space-y-3 overflow-y-auto">
            {(diff.archivos ?? []).map((f) => (
              <li key={f.ruta}>
                <p className="text-xs text-ink">{f.ruta} <span className="text-muted">+{f.adiciones} −{f.borrados}</span></p>
                <pre className="overflow-x-auto text-[11px] leading-snug">{(f.parche ?? '').split('\n').map((l, i) => <span key={i} className={l.startsWith('+') ? 'block text-diff-add' : l.startsWith('-') ? 'block text-diff-del' : 'block'}>{l || ' '}</span>)}</pre>
              </li>
            ))}
          </ul>
        ))}
      </Modal>

      <Modal
        open={Boolean(merge)}
        title="Fusionar pull request"
        onClose={() => setMerge(null)}
        actions={
          <>
            <Button data-close onClick={() => setMerge(null)}>Cancelar</Button>
            <Button variant="primary" disabled={!merge || merge.typed.trim() !== String(merge.run.pr?.numero)} onClick={() => { const m = merge; setMerge(null); call('/agents/merge', { runId: m.run.runId, sha: m.run.pr.sha, numero: m.run.pr.numero }, 'Pull request fusionado.'); }}>Fusionar</Button>
          </>
        }
      >
        {merge && (
          <div className="space-y-3">
            <p>Vas a fusionar el PR #{merge.run.pr?.numero} de {merge.run.repo} en {merge.run.pr?.base}. Se fusiona exactamente la versión revisada ({String(merge.run.pr?.sha ?? '').slice(0, 7)}); si cambia antes, no se fusiona.</p>
            <Field label="Escribe el número del PR para confirmar">{(id) => <Input id={id} inputMode="numeric" autoComplete="off" value={merge.typed} onChange={(e) => setMerge({ ...merge, typed: e.target.value })} />}</Field>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(changes)}
        title="Pedir cambios"
        onClose={() => setChanges(null)}
        actions={
          <>
            <Button data-close onClick={() => setChanges(null)}>Cancelar</Button>
            <Button variant="primary" disabled={!changes?.text.trim()} onClick={() => { const c = changes; setChanges(null); call('/agents/changes', { runId: c.run.runId, feedback: c.text.trim() }, 'Cambios pedidos al agente.'); }}>Pedir cambios</Button>
          </>
        }
      >
        {changes && <Field label="Qué debe cambiar">{(id) => <textarea id={id} className="field" rows={5} maxLength={1500} value={changes.text} onChange={(e) => setChanges({ ...changes, text: e.target.value })} />}</Field>}
      </Modal>

      <Modal
        open={Boolean(cancel)}
        title="Cancelar agente"
        onClose={() => setCancel(null)}
        actions={
          <>
            <Button data-close onClick={() => setCancel(null)}>Volver</Button>
            <Button variant="danger" onClick={() => { const c = cancel; setCancel(null); call('/agents/cancel', { runId: c.run.runId, cerrarPr: c.close, ...(c.close && { numero: c.run.pr?.numero }) }, 'Agente cancelado.'); }}>Cancelar agente</Button>
          </>
        }
      >
        {cancel && (
          <div className="space-y-3">
            <p>El agente dejará de trabajar en «{cancel.run.ticket ?? cancel.run.ticketId}».</p>
            {cancel.run.pr && (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={cancel.close} onChange={(e) => setCancel({ ...cancel, close: e.target.checked })} />
                Cerrar también el pull request #{cancel.run.pr.numero} sin fusionar
              </label>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
