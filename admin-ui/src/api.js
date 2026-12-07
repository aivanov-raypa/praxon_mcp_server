import axios from 'axios';

let csrf = null;
const unauthorizedListeners = new Set();

export const setCsrf = (token) => {
  csrf = token;
};
/** Called when any request answers 401 (session expired or closed): the app goes back to the login page. */
export const onUnauthorized = (fn) => {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
};

/** One Axios instance for the whole console: same-origin cookie session, CSRF token on every change. */
export const api = axios.create({ baseURL: '/admin/api', withCredentials: true, timeout: 120_000, headers: { Accept: 'application/json' } });

api.interceptors.request.use((config) => {
  if (config.method?.toLowerCase() !== 'get' && csrf) config.headers['X-CSRF-Token'] = csrf;
  return config;
});
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401 && !String(err.config?.url).startsWith('/login') && err.config?.url !== '/me') for (const fn of unauthorizedListeners) fn();
    return Promise.reject(err);
  },
);

/** A message for the person: the server's own (they are written for the administrator) or a generic one. */
export const errorMessage = (err) => {
  const message = err?.response?.data?.message;
  if (message) return message;
  if (err?.code === 'ECONNABORTED') return 'El servidor tarda demasiado en responder.';
  const status = err?.response?.status;
  if (status === 404) return 'La consola no está activada en el servidor (necesita DATABASE_URL y ADMIN_ENCRYPTION_KEY) o el proxy no apunta a Praxon.';
  if (status) return `El servidor respondió con un error inesperado (${status}).`;
  return 'No se puede contactar con el servidor.';
};
export const statusOf = (err) => err?.response?.status ?? 0;
