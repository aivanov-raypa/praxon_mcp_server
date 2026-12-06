// Shared pieces of the admin console page: no framework, no external resources (strict CSP).
export const state = { csrf: null, email: null, section: null, onUnauthorized: () => {} };

/** Builds an element safely (data is never put in with innerHTML). */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}

export async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch(`/admin/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { ...(method !== 'GET' && { 'Content-Type': 'application/json' }), ...(method !== 'GET' && { 'X-CSRF-Token': state.csrf }) },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') state.onUnauthorized();
  if (!res.ok) throw Object.assign(new Error(data.message ?? 'Error'), { status: res.status });
  return data;
}

/** Sections of the console: { id, title, render(container) }, in the order of the tabs. */
export const sections = [];

export const formatTime = (iso) => new Date(iso).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'medium' });
