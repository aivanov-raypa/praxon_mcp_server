import { api, formatTime, h, sections } from './lib.js';

const FIELDS = [
  ['event', 'Evento', 'p. ej. tool_call'],
  ['org', 'Org', ''],
  ['user', 'Usuario', 'id de Salesforce'],
  ['texto', 'Texto', 'contiene…'],
];

function detail(e) {
  const { ts: _ts, event: _event, ...rest } = e;
  return JSON.stringify(rest);
}

async function render(container) {
  const inputs = Object.fromEntries(FIELDS.map(([k, , ph]) => [k, h('input', { name: k, placeholder: ph })]));
  const since = h('input', { type: 'datetime-local', name: 'desde' });
  const limit = h('select', { name: 'limit' }, [50, 100, 200].map((n) => h('option', { value: n }, `${n} eventos`)));
  const body = h('tbody');
  const info = h('span', { class: 'muted' });

  async function search() {
    const q = new URLSearchParams({ limit: limit.value });
    for (const [k, el] of Object.entries(inputs)) if (el.value.trim()) q.set(k, el.value.trim());
    if (since.value) q.set('desde', new Date(since.value).toISOString());
    info.textContent = 'Buscando…';
    try {
      const { events } = await api(`/audit?${q}`);
      body.replaceChildren(...events.map((e) => h('tr', {}, h('td', {}, formatTime(e.ts)), h('td', {}, h('code', {}, e.event)), h('td', {}, h('pre', {}, detail(e))))));
      info.textContent = `${events.length} eventos (más recientes primero).`;
    } catch (err) {
      body.replaceChildren();
      info.textContent = err.message;
    }
  }

  container.append(
    h('div', { class: 'card' },
      h('form', { class: 'toolbar', onsubmit: (e) => { e.preventDefault(); search(); } },
        FIELDS.map(([k, label]) => h('label', {}, label, inputs[k])),
        h('label', {}, 'Desde', since),
        h('label', {}, 'Cantidad', limit),
        h('button', { type: 'submit', class: 'primary' }, 'Buscar'),
      ),
      info,
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Fecha'), h('th', {}, 'Evento'), h('th', {}, 'Detalle'))), body),
    ),
  );
  await search();
}

sections.push({ id: 'audit', title: 'Auditoría', render });
