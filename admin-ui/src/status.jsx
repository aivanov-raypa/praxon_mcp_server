import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, errorMessage } from './api.js';

const StatusContext = createContext(null);
export const useStatus = () => useContext(StatusContext);

const POLL_MS = 15_000;
/** Without input for this long the polling stops: every request renews the session, so polling forever would defeat the idle timeout. */
const IDLE_MS = 5 * 60_000;

/** One shared reading of /status for the header and the Estado page; it pauses when the tab is hidden or nobody is using it. */
export function StatusProvider({ children }) {
  const [state, setState] = useState({ data: null, error: '', at: 0 });
  const lastInput = useRef(Date.now());

  const load = useCallback(
    () =>
      api.get('/status').then(
        (r) => setState({ data: r.data, error: '', at: Date.now() }),
        (e) => setState((s) => ({ ...s, error: errorMessage(e) })),
      ),
    [],
  );

  useEffect(() => {
    load();
    const touch = () => {
      const wasIdle = Date.now() - lastInput.current >= IDLE_MS;
      lastInput.current = Date.now();
      if (wasIdle) load();
    };
    const events = ['pointerdown', 'keydown'];
    for (const ev of events) window.addEventListener(ev, touch, { passive: true });
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastInput.current < IDLE_MS) load();
    }, POLL_MS);
    const onVisible = () => document.visibilityState === 'visible' && Date.now() - lastInput.current < IDLE_MS && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      for (const ev of events) window.removeEventListener(ev, touch);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, [load]);

  const value = useMemo(() => ({ ...state, reload: load }), [state, load]);
  return <StatusContext.Provider value={value}>{children}</StatusContext.Provider>;
}
