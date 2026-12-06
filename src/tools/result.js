import { compactar } from './compact.js';

/**
 * Result of a tool as it is returned to the model. If it carries `_imagen` ({ mediaType, base64 }) it is sent as an
 * image block (the model sees it) followed by a text block with the remaining fields; otherwise it is the usual JSON,
 * compacted (see compact.js). If it still exceeds the cap, the JSON is NOT cut in half (the model would receive a broken piece):
 * long texts are shortened and lists are limited, with a mark of what was trimmed, until it fits.
 */
const PASOS = [
  { maxStr: 2500 },
  { maxStr: 1200 },
  { maxStr: 600, maxItems: 30 },
  { maxStr: 300, maxItems: 15 },
  { maxStr: 150, maxItems: 8 },
];

export function ajustar(v, maxChars) {
  const base = v ?? { ok: true };
  for (const paso of PASOS) {
    const s = JSON.stringify(compactar(base, paso));
    if (s.length <= maxChars) return s;
  }
  const ultimo = JSON.stringify(compactar(base, PASOS.at(-1)));
  return JSON.stringify({ recortado: true, aviso: 'El resultado era demasiado largo y se ha cortado; pide algo más concreto.', texto: ultimo.slice(0, Math.max(200, maxChars - 200)) });
}

export function serializeResult(out, maxChars = 8000) {
  const img = out && typeof out === 'object' ? out._imagen : null;
  if (img?.base64 && img?.mediaType) {
    const { _imagen, ...resto } = out;
    return [
      { type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.base64 } },
      { type: 'text', text: ajustar(resto, maxChars) },
    ];
  }
  return ajustar(out, maxChars);
}

/** Plain text of a serialized result (for logs): images are summarized as "[imagen]". */
export function resultText(content) {
  if (typeof content === 'string') return content;
  return (content ?? []).map((b) => (b.type === 'text' ? b.text : '[imagen]')).join(' ');
}
