import { useEffect, useId, useRef } from 'react';
import { LoaderCircle, X } from 'lucide-react';
import { ScanBar, TickRule } from './hud.jsx';

const cx = (...parts) => parts.filter(Boolean).join(' ');

/** Diagnostic panel (HudFrame in the app): thin line, corners marked, and a technical label as its title. */
export function Panel({ title, action, children, className = '', tone = 'line' }) {
  return (
    <section className={cx('hud p-5', tone === 'warn' && 'hud-warn', tone === 'alert' && 'hud-alert', className)}>
      {(title || action) && (
        <header className="mb-4 flex items-center justify-between gap-3">
          {title && <h2 className="label mark">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

/** Title in light weight, a tick rule under it, and an optional line of technical status (`status`) above. */
export function PageHeader({ title, status, children }) {
  return (
    <div className="mb-6 max-w-3xl animate-rise">
      {status && <p className="label mark mb-1">{status}</p>}
      <h1 className="font-display text-2xl font-light tracking-wide md:text-3xl">{title}</h1>
      <TickRule className="my-3 [mask-image:linear-gradient(90deg,#000_55%,transparent)]" />
      {children && <p className="text-sm leading-relaxed text-muted">{children}</p>}
    </div>
  );
}

const BUTTON = {
  primary: 'bg-accent text-deep hover:bg-accent/85 disabled:bg-accent/40',
  ghost: 'border border-line text-ink hover:border-accent disabled:opacity-50',
  danger: 'bg-alert text-deep hover:bg-alert/85 disabled:bg-alert/40',
  warn: 'bg-warn text-deep hover:bg-warn/85 disabled:bg-warn/40',
};
export function Button({ variant = 'ghost', busy = false, icon: Icon, children, className = '', ...props }) {
  return (
    <button type="button" {...props} disabled={props.disabled || busy} className={cx('inline-flex items-center justify-center gap-2 rounded-[3px] px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed', BUTTON[variant], className)}>
      {busy ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : Icon && <Icon className="size-4" aria-hidden />}
      {children}
    </button>
  );
}

const PILL = { on: 'border-ok text-ok', off: 'border-muted text-muted', warn: 'border-warn text-warn', bad: 'border-alert text-alert' };
/** Chip of the app (Hud.chip): monospace, bold, upper case, 1 px outline in the status colour. */
export function Pill({ tone = 'off', children }) {
  return <span className={cx('inline-flex items-center gap-1.5 rounded-[2px] border px-2 py-[3px] font-mono text-[10px] font-bold tracking-[0.12em] uppercase', PILL[tone])}>{children}</span>;
}

export function Field({ label, hint, children }) {
  const id = useId();
  return (
    <div className="block text-sm">
      <label htmlFor={id} className="mb-1 block font-medium text-ink">
        {label}
      </label>
      {typeof children === 'function' ? children(id) : children}
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}
export const Input = ({ id, ...props }) => <input id={id} {...props} className={cx('field', props.className)} />;
export const Select = ({ id, children, ...props }) => (
  <select id={id} {...props} className={cx('field', props.className)}>
    {children}
  </select>
);

/** Accessible switch (role="switch"); the state is also written in words next to it by the caller. */
export function Switch({ checked, onChange, label, disabled }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} className={cx('relative h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-50', checked ? 'border-accent bg-accent/25' : 'border-line bg-raised')}>
      <span className={cx('absolute top-0.5 size-4.5 rounded-full transition-all', checked ? 'left-[1.375rem] bg-accent' : 'left-0.5 bg-muted')} />
    </button>
  );
}

/** Confirmation dialog: focus goes in and stays in (Tab cycles), Escape closes, focus goes back to where it came from. */
export function Modal({ open, title, children, onClose, actions, wide = false }) {
  const ref = useRef(null);
  const close = useRef(onClose);
  close.current = onClose; // the effect below must not re-run (and steal focus) every time the page re-renders
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    const focusable = () => [...ref.current.querySelectorAll('button:not([disabled])')];
    (ref.current.querySelector('button:not([data-close])') ?? focusable()[0])?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab') return undefined;
      const items = focusable();
      const first = items[0];
      const last = items.at(-1);
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
      return undefined;
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      (previous?.isConnected ? previous : document.querySelector('main'))?.focus?.(); // the control may be gone (a filter removed its row)
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-deep/80 p-4 backdrop-blur-sm" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cx('hud w-full animate-rise', wide ? 'max-w-2xl' : 'max-w-md')}>
        <div className="p-6">
          <div className="mb-3 flex items-start justify-between gap-4">
            <h2 className="font-display text-lg font-light tracking-wide">{title}</h2>
            <button type="button" data-close onClick={onClose} aria-label="Cerrar" className="text-muted hover:text-ink">
              <X className="size-5" />
            </button>
          </div>
          <div className={cx('text-sm leading-relaxed text-muted', wide && 'max-h-[60vh] overflow-y-auto pr-1')}>{children}</div>
          <div className="mt-6 flex justify-end gap-3">{actions}</div>
        </div>
      </div>
    </div>
  );
}

export function Empty({ title, children }) {
  return (
    <div className="grid place-items-center px-4 py-12 text-center">
      <svg viewBox="0 0 64 64" className="mb-4 size-14 text-muted/60" fill="none" stroke="currentColor" aria-hidden>
        <circle cx="32" cy="32" r="30" strokeWidth="1" strokeDasharray="2 4" />
        <circle cx="32" cy="32" r="20" strokeWidth="1" />
        <circle cx="32" cy="32" r="10" strokeWidth="1" strokeDasharray="1 3" />
        <path d="M32 2v8M32 54v8M2 32h8M54 32h8" strokeWidth="1" />
        <circle cx="32" cy="32" r="2" className="fill-warn stroke-none" />
      </svg>
      <p className="font-display text-lg">{title}</p>
      {children && <p className="mt-1 max-w-md text-sm text-muted">{children}</p>}
    </div>
  );
}

export const Loading = ({ label = 'Cargando' }) => (
  <div className="py-8" role="status">
    <ScanBar active className="mb-3 max-w-xs" />
    <p className="label">{label}…</p>
  </div>
);
