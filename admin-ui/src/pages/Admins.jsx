import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Trash2, Unlock, UserPlus } from 'lucide-react';
import { api, errorMessage } from '../api.js';
import { useToast } from '../toast.jsx';
import { Button, Empty, Field, Input, Loading, Modal, PageHeader, Panel, Pill } from '../ui.jsx';

/** Administrators who can enter the console. A new one sees the password and the QR once; the second factor is theirs to set up. */
export default function Admins() {
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(null);
  const [removing, setRemoving] = useState(null);

  const load = useCallback(async () => {
    try {
      setData((await api.get('/admins')).data);
      setError('');
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const { data: r } = await api.post('/admins/create', { email: email.trim(), ...(password && { password }) });
      setCreated({ ...r, email: email.trim() });
      setEmail('');
      setPassword('');
      load();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function act(path, body, ok) {
    try {
      await api.post(path, body);
      toast.ok(ok);
      load();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  if (error) return <Empty title="No se pueden cargar los administradores">{error}</Empty>;
  if (!data) return <Loading />;
  const full = data.admins.length >= data.max;
  return (
    <>
      <PageHeader title="Administradores" status={`${data.admins.length} de ${data.max}`}>
        Personas que pueden entrar en esta consola para probar y ver todo lo que Praxon puede hacer. Cada una entra con su contraseña y su segundo factor, y todo lo que hace queda en la auditoría.
      </PageHeader>
      <div className="grid gap-5 lg:grid-cols-[1fr_22rem]">
        <Panel title="Quién tiene acceso">
          <ul className="divide-y divide-line">
            {data.admins.map((a) => (
              <li key={a.email} className="flex flex-wrap items-center gap-3 py-3">
                <span className="min-w-0 flex-1 truncate">{a.email}</span>
                {a.you && <Pill tone="on">Tú</Pill>}
                {a.locked && <Pill tone="bad">Bloqueado</Pill>}
                {a.locked && <Button icon={Unlock} onClick={() => act('/admins/unlock', { email: a.email }, 'Administrador desbloqueado.')}>Desbloquear</Button>}
                {!a.you && <Button variant="danger" icon={Trash2} onClick={() => setRemoving(a)} aria-label={`Quitar a ${a.email}`}>Quitar</Button>}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Añadir administrador">
          <form onSubmit={create} className="space-y-4">
            <Field label="Correo">{(id) => <Input id={id} type="email" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
            <Field label="Contraseña inicial" hint="Si la dejas vacía, Praxon genera una de 20 caracteres. Mínimo 14.">
              {(id) => <Input id={id} type="text" autoComplete="off" minLength={14} value={password} onChange={(e) => setPassword(e.target.value)} />}
            </Field>
            <Button type="submit" variant="primary" icon={UserPlus} busy={busy} disabled={full || !email.trim()}>Añadir administrador</Button>
            {full && <p className="text-xs text-warn">Se ha llegado al máximo de {data.max}. Quita a alguien para añadir otro.</p>}
          </form>
        </Panel>
      </div>
      <PasswordPanel />
      <Modal open={Boolean(created)} title="Administrador añadido" onClose={() => setCreated(null)} actions={<Button variant="primary" onClick={() => setCreated(null)}>Ya lo he guardado</Button>}>
        {created && (
          <div className="space-y-3">
            <p>Entrégale estos datos por un canal seguro. <strong className="text-ink">No volverán a mostrarse.</strong></p>
            <p>Correo: <span className="text-ink">{created.email}</span></p>
            {created.password && (
              <p className="flex items-center gap-2">
                Contraseña: <code className="rounded-xs bg-deep px-2 py-1 text-ink">{created.password}</code>
                <button type="button" aria-label="Copiar contraseña" onClick={() => navigator.clipboard?.writeText(created.password).then(() => toast.ok('Contraseña copiada.'))}><Copy className="size-4" /></button>
              </p>
            )}
            {created.qr && (
              <div>
                <p className="mb-2">Segundo factor: que escanee este código con su app de autenticación.</p>
                <img src={created.qr} alt="Código QR del segundo factor" className="size-40 bg-white p-2" />
                {created.secret && <p className="mt-2 break-all text-xs">Clave manual: <code className="text-ink">{created.secret}</code></p>}
              </div>
            )}
          </div>
        )}
      </Modal>
      <Modal
        open={Boolean(removing)}
        title="Quitar administrador"
        onClose={() => setRemoving(null)}
        actions={
          <>
            <Button data-close onClick={() => setRemoving(null)}>Cancelar</Button>
            <Button variant="danger" onClick={() => { const a = removing; setRemoving(null); act('/admins/remove', { email: a.email }, 'Administrador quitado.'); }}>Quitar administrador</Button>
          </>
        }
      >
        {removing && <p>{removing.email} dejará de poder entrar y se cerrarán sus sesiones.</p>}
      </Modal>
    </>
  );
}

function PasswordPanel() {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api.post('/me/password', { current, next });
      toast.ok('Contraseña cambiada. Se han cerrado tus otras sesiones.');
      setCurrent('');
      setNext('');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Cambiar mi contraseña" className="mt-5 max-w-xl">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Contraseña actual">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />}</Field>
        <Field label="Contraseña nueva" hint="Mínimo 14 caracteres.">{(id) => <Input id={id} type="password" autoComplete="new-password" required minLength={14} value={next} onChange={(e) => setNext(e.target.value)} />}</Field>
        <div className="sm:col-span-2"><Button type="submit" icon={KeyRound} busy={busy}>Cambiar contraseña</Button></div>
      </form>
    </Panel>
  );
}
