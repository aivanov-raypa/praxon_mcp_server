import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api.js';
import { useAuth } from '../auth.jsx';
import logo from '../assets/raypa-logo.png';
import { Sphere } from '../aura.jsx';
import { Button, Field, Input } from '../ui.jsx';

/** A session answer always carries the CSRF token; anything else is not a login. */
const session = (data) => {
  if (!data?.csrf) throw new Error('Respuesta inesperada del servidor.');
  return data;
};

export default function Login() {
  const { enter } = useAuth();
  const [mode, setMode] = useState(null);
  const [step, setStep] = useState('credentials');
  const [challenge, setChallenge] = useState(null);
  const [form, setForm] = useState({ email: '', password: '', code: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const loadMode = () => api.get('/mode').then((r) => { setMode(r.data.secondFactor); setError(''); }, (e) => setError(errorMessage(e)));
  useEffect(() => {
    loadMode();
  }, []);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (mode === 'totp') {
        enter(session((await api.post('/login', { email: form.email, password: form.password, code: form.code })).data));
      } else if (step === 'credentials') {
        setChallenge((await api.post('/login', { email: form.email, password: form.password })).data.challenge);
        setStep('code');
      } else {
        enter(session((await api.post('/login/verify', { challenge, code: form.code })).data));
      }
    } catch (err) {
      setError(err.response ? errorMessage(err) : err.message === 'Respuesta inesperada del servidor.' ? err.message : errorMessage(err));
      if (step === 'code' && err.response?.status !== 429) setForm((f) => ({ ...f, code: '' }));
    } finally {
      setBusy(false);
    }
  }

  const asksCode = mode === 'totp' || step === 'code';
  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4">
      <Sphere mode="idle" className="pointer-events-none absolute top-1/2 left-1/2 size-[min(120vw,56rem)] -translate-x-1/2 -translate-y-1/2 opacity-40" />
      <main className="relative z-10 w-full max-w-sm animate-rise">
        <img src={logo} alt="RAYPA" className="mx-auto mb-6 h-7 w-auto" />
        <h1 className="mb-1 text-center font-display text-4xl font-light tracking-[0.3em]">Praxon</h1>
        <p className="label mb-8 text-center">Consola de administración</p>
        <div>
          <form onSubmit={submit} className="hud flex flex-col gap-4 !bg-panel/95 p-6 backdrop-blur">
            {step === 'credentials' && (
              <>
                <Field label="Correo">{(id) => <Input id={id} type="email" autoComplete="username" required autoFocus value={form.email} onChange={set('email')} />}</Field>
                <Field label="Contraseña">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={form.password} onChange={set('password')} />}</Field>
              </>
            )}
            {asksCode && (
              <Field label={mode === 'totp' ? 'Código de la app de autenticación' : 'Código recibido por correo'} hint={mode === 'email' && step === 'code' ? 'Si el correo y la contraseña son correctos, te hemos enviado un código de 6 cifras. Caduca en 5 minutos.' : undefined}>
                {(id) => <Input id={id} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus={step === 'code'} value={form.code} onChange={set('code')} className="tracking-[0.5em]" />}
              </Field>
            )}
            {error && (
              <p role="alert" className="bubble !border-l-alert bg-alert/10 px-3 py-2 text-sm text-alert">
                {error}
              </p>
            )}
            {mode === null && error && <Button onClick={loadMode}>Reintentar</Button>}
            <Button type="submit" variant="primary" busy={busy} disabled={mode === null}>
              {mode === 'email' && step === 'credentials' ? 'Enviar código' : 'Entrar'}
            </Button>
            {step === 'code' && mode === 'email' && (
              <button type="button" onClick={() => { setStep('credentials'); setError(''); setForm((f) => ({ ...f, code: '' })); }} className="text-sm text-muted hover:text-ink">
                Empezar de nuevo
              </button>
            )}
          </form>
        </div>
        <p className="mt-6 text-center text-xs text-muted">Cada acceso queda registrado en la auditoría.</p>
      </main>
    </div>
  );
}
