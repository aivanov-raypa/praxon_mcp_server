import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';

const ToastContext = createContext(null);
export const useToast = () => useContext(ToastContext);

/** Short confirmations and errors, announced to screen readers. The wording of an action is the same in its button and its toast. */
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const next = useRef(0);
  const push = useCallback((kind, text) => {
    const id = next.current++;
    setItems((list) => [...list.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((list) => list.filter((i) => i.id !== id)), kind === 'error' ? 8000 : 4000);
  }, []);
  const api = useMemo(() => ({ ok: (t) => push('ok', t), error: (t) => push('error', t) }), [push]);
  return (
    <ToastContext.Provider value={api}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {items.map((i) => (
          <div key={i.id} role={i.kind === 'error' ? 'alert' : 'status'} className={`rounded-[3px] pointer-events-auto flex items-start gap-3 border-l-2 bg-raised px-4 py-3 text-sm shadow-lg shadow-black/40 ${i.kind === 'error' ? 'border-alert' : 'border-accent'}`}>
            {i.kind === 'error' ? <CircleAlert className="mt-0.5 size-4 shrink-0 text-alert" aria-hidden /> : <CircleCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />}
            <span>{i.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
