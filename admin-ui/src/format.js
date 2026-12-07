export const formatTime = (iso) => {
  const d = new Date(iso);
  return iso && !Number.isNaN(d.getTime()) ? d.toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'medium' }) : '';
};
export const eur = (n) => `${Number(n ?? 0).toFixed(2).replace('.', ',')} €`;
export const duration = (seconds) => {
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} días`;
};
