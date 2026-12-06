import { api, h, sections } from './lib.js';

const RISK = { read: 'LECTURA', write: 'ESCRITURA', local: 'LOCAL' };

async function render(container) {
  const { tools } = await api('/tools');
  const byConnector = Map.groupBy(tools, (t) => t.connector);

  async function toggle(tool, enabled) {
    if (enabled && tool.risk === 'write' && !confirm(`Praxon podrá volver a usar ${tool.name}, que modifica datos. ¿Activar?`)) return false;
    await api('/tools/toggle', { method: 'POST', body: { name: tool.name, enabled } });
    return true;
  }

  const cards = [...byConnector].sort(([a], [b]) => a.localeCompare(b)).map(([connector, list]) =>
    h('div', { class: 'card' },
      h('h2', {}, connector.toUpperCase()),
      h('table', {}, h('tbody', {}, list.map((tool) => {
        const pill = h('span', { class: `pill ${tool.enabled ? 'on' : 'off'}` }, tool.enabled ? 'Activa' : 'Apagada');
        const button = h('button', { type: 'button' }, tool.enabled ? 'Desactivar' : 'Activar');
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            if (await toggle(tool, !tool.enabled)) {
              tool.enabled = !tool.enabled;
              pill.className = `pill ${tool.enabled ? 'on' : 'off'}`;
              pill.textContent = tool.enabled ? 'Activa' : 'Apagada';
              button.textContent = tool.enabled ? 'Desactivar' : 'Activar';
            }
          } catch (err) {
            alert(err.message);
          } finally {
            button.disabled = false;
          }
        });
        return h('tr', {}, h('td', {}, h('code', {}, tool.name), h('div', { class: 'muted' }, String(tool.description ?? '').slice(0, 140))), h('td', {}, RISK[tool.risk] ?? tool.risk), h('td', {}, pill), h('td', {}, button));
      }))),
    ));
  container.append(...cards);
}

sections.push({ id: 'tools', title: 'Herramientas', render });
