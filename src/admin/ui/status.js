import { api, formatTime, h, sections } from './lib.js';

const eur = (n) => `${Number(n ?? 0).toFixed(2)} €`;

async function render(container) {
  const s = await api('/status');
  const paused = Boolean(s.pause);
  const reload = () => {
    container.replaceChildren();
    return render(container).catch((err) => container.append(h('p', { class: 'error' }, err.message)));
  };

  const toggle = async () => {
    if (!paused && !confirm('¿Activar la pausa? Praxon no hará ningún cambio hasta que la reanudes.')) return;
    try {
      await api('/pause', { method: 'POST', body: { on: !paused } });
    } catch (err) {
      alert(err.message);
    }
    reload(); // always redraw from the real state (someone else may have changed it)
  };

  const b = s.budget;
  container.append(
    h('div', { class: 'card' },
      h('h2', {}, 'Interruptor de emergencia'),
      h('p', {}, h('span', { class: `pill ${paused ? 'off' : 'on'}` }, paused ? 'EN PAUSA' : 'Funcionando'),
        paused ? ` ${s.pause.desde ? `desde ${formatTime(s.pause.desde)} ` : ''}por ${s.pause.por ?? '?'}${s.pause.motivo ? ` (${s.pause.motivo})` : ''}` : ''),
      h('button', { type: 'button', class: paused ? 'primary' : 'danger', onclick: toggle }, paused ? 'Reanudar' : 'Pausar Praxon'),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'Herramientas'),
      h('p', {}, `${s.tools.total} registradas, ${s.tools.disabled} desactivadas.`),
    ),
    b && h('div', { class: 'card' },
      h('h2', {}, 'Presupuesto de IA (hoy)'),
      h('p', {}, `${eur(b.gastoEur)}${b.topeEur ? ` de ${eur(b.topeEur)}${b.pct != null ? ` (${b.pct.toFixed(0)} %)` : ''}` : ' (sin tope)'} · nivel: ${b.nivel}`),
      h('p', { class: 'muted' }, `Llamadas: ${b.llamadas.minuto ?? '?'} en el último minuto, ${b.llamadas.hora ?? '?'} en la última hora.`),
    ),
    h('p', { class: 'muted' }, `Servidor activo desde hace ${Math.round(s.uptimeSeconds / 60)} min.`),
  );
}

sections.push({ id: 'status', title: 'Estado', render });
