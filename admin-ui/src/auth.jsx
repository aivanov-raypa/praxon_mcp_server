import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onUnauthorized, setCsrf } from './api.js';

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

/** Session state of the console. `status`: loading (checking the cookie), out (login page) or in. */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null });

  const enter = useCallback((session) => {
    setCsrf(session.csrf);
    setState({ status: 'in', user: { email: session.email, expiresAt: session.expiresAt } });
  }, []);
  const leave = useCallback(() => {
    setCsrf(null);
    setState({ status: 'out', user: null });
  }, []);

  useEffect(() => {
    api.get('/me').then((r) => enter(r.data), leave);
    return onUnauthorized(leave);
  }, [enter, leave]);

  const logout = useCallback(async () => {
    await api.post('/logout', {}).catch(() => {});
    leave();
  }, [leave]);

  const value = useMemo(() => ({ ...state, enter, logout }), [state, enter, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
