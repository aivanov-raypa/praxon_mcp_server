import { useCallback, useEffect, useState } from 'react';
import { Bell as BellIcon } from 'lucide-react';
import { api, errorMessage } from './api.js';
import { formatTime } from './format.js';
import { useStatus } from './status.jsx';
import { Button, Loading, Modal } from './ui.jsx';

/**
 * The bell in the top bar: the alerts Praxon has raised (failed logins, forged tickets, pause, spending cap...). They are listed here
 * whether or not the email goes out. The badge counts the ones raised since the administrator last opened the list; "last seen" is a
 * convenience kept in this browser only.
 */
const SEEN_KEY = 'praxon.avisos.visto';
const readSeen = () => {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
};
const writeSeen = (ms) => {
  try {
    localStorage.setItem(SEEN_KEY, String(ms));
  } catch {
    /* storage unavailable: the badge just comes back next time */
  }
};
const mins = (n) => (n === 1 ? '1 minuto' : `${n} minutos`);

export default function Bell() {
  const status = useStatus();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);

  const load = useCallback(
    () =>
      api.get('/alerts').then(
        (r) => {
          setData(r.data);
          setError('');
        },
        (e) => setError(errorMessage(e)),
      ),
    [],
  );
  // Once at the start and again only when the server says a new alert was raised (the status reading already carries that).
  const last = status?.data?.avisos?.ultimo ?? null;
  useEffect(() => {
    load();
  }, [load, last]);

  const unseen = (data?.recientes ?? []).filter((a) => Date.parse(a.ts) > seen).length;
  const show = () => {
    setOpen(true);
    load();
  };
  const close = () => {
    setOpen(false);
    // What was seen is the newest alert the server showed, not the browser's clock (which can be off).
    const newest = Math.max(seen, ...(data?.recientes ?? []).map((a) => Date.parse(a.ts) || 0));
    writeSeen(newest);
    setSeen(newest);
  };

  return (
    <>
      <button type="button" onClick={show} aria-label={unseen ? `Avisos: ${unseen} sin ver` : 'Avisos'} className="relative grid size-8 place-items-center rounded-full text-muted transition-colors hover:text-ink">
        <BellIcon className="size-[18px]" aria-hidden />
        {unseen > 0 && (
          <span className="absolute -top-0.5 -right-0.5 grid min-w-4 place-items-center rounded-full bg-warn px-1 font-mono text-[10px] leading-4 font-bold text-deep">{unseen > 9 ? '9+' : unseen}</span>
        )}
      </button>

      <Modal open={open} title="Avisos de Praxon" onClose={close} wide actions={<Button onClick={close}>Cerrar</Button>}>
        {!data && (error ? <p role="alert" className="text-alert">{error}</p> : <Loading />)}
        {data && (
          <div className="space-y-5">
            <p className="text-xs">
              {data.correo.activo ? `Cada aviso también se envía por correo a ${data.correo.destinos} dirección(es).` : 'El correo de avisos no está configurado: los avisos solo se ven aquí.'}
            </p>
            {error && <p role="alert" className="text-alert">No se ha podido actualizar ({error}).</p>}
            {data.recientes.length === 0 ? (
              <p className="py-4 text-center">No ha saltado ningún aviso.</p>
            ) : (
              <ul className="space-y-2">
                {data.recientes.map((a) => (
                  <li key={`${a.ts}-${a.regla}`} className="rounded-[3px] border border-line/70 bg-panel/50 p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="font-medium text-ink">{a.titulo}</span>
                      <time className="font-mono text-xs" dateTime={a.ts}>{formatTime(a.ts)}</time>
                    </div>
                    <p className="mt-1 text-xs">
                      {a.veces > 1 ? `${a.veces} eventos en ${mins(a.ventanaMin)}. ` : ''}
                      {a.omitidos ? `Se omitieron ${a.omitidos} iguales. ` : ''}
                      {a.enviado ? 'Enviado por correo.' : 'Solo en la consola.'}
                    </p>
                    {a.ultimo?.event && (
                      <p className="mt-1 font-mono text-[11px] text-muted/80">
                        {[a.ultimo.event, a.ultimo.reason, a.ultimo.user, a.ultimo.remote].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <details>
              <summary className="cursor-pointer text-xs text-ink">Qué avisa Praxon</summary>
              <ul className="mt-2 space-y-1 text-xs">
                {data.reglas.map((r) => (
                  <li key={r.id}>
                    {r.title}
                    <span className="text-muted/70"> · {r.count > 1 ? `a partir de ${r.count} en ${mins(r.windowMinutes)}` : 'cada vez'}</span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}
      </Modal>
    </>
  );
}
