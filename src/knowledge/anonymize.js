/**
 * Removes personal data from a text BEFORE it is embedded and stored (cases, emails, reports of the history).
 * Layers: (1) names the source knows (contact, account, technician) are replaced, whole and also word by word (first name or
 * surname alone); (2) patterns: emails, URLs, IBAN, card numbers, Spanish tax ids (NIF/NIE/CIF), phone numbers; (3) quoted reply
 * chains and signatures are cut.
 * It is a reduction, not a guarantee: free-text names the source does not know cannot be found by patterns. That is why the
 * history enters as DRAFT, is sampled by an administrator before approving, and every passage is re-checked against the
 * agent's own Salesforce permissions when it is shown (see tools/knowledge.js).
 * Every quantifier is bounded and the input is capped: the text is written by customers, so it must not be able to stall the process.
 */
export const MAX_INPUT = 50_000;

const PATTERNS = [
  [/\bhttps?:\/\/[^\s<>"')]{1,500}/gi, '[ENLACE]'],
  [/[\p{L}\p{N}._+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,5}/gu, '[EMAIL]'],
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/gi, '[IBAN]'],
  [/\b(?:\d[ -]?){13,19}\b/g, '[TARJETA]'],
  [/\b[XYZ][ -]?\d{7}[ -]?[A-Z]\b/gi, '[ID]'],
  [/\b\d{1,2}\.?\d{3}\.?\d{3}[ -]?[A-Z]\b/gi, '[ID]'],
  [/\b[ABCDEFGHJNPQRSUVW][ -]?\d{7}[ -]?[0-9A-J]\b/gi, '[ID]'],
  [/(?<![\w])(?:\+|00)\d{1,3}[ .-]?(?:\(?\d{1,4}\)?[ .-]?){2,5}\d\b/g, '[TELÉFONO]'],
  [/(?<![\d])(?:\d[ .-]?){8}\d(?![\d])/g, '[TELÉFONO]'], // nine digits, with or without separators
];
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const CUTS = [/^[ \t]*>.*$/gm, /^-{2,}[ \t]*(?:original message|mensaje original).*$/gim, /^(?:el|on) [^\n]{5,120}(?:escribió|wrote):[ \t]*$[\s\S]*/gim, /^--[ \t]*$[\s\S]*/gm];
/** Particles that are not worth replacing on their own when a name is split into words. */
const PARTICLES = new Set(['del', 'las', 'los', 'van', 'von', 'der', 'den', 'san', 'santa', 'sant', 'the', 'and']);

export function anonymize(text, { names = [] } = {}) {
  let out = String(text ?? '').slice(0, MAX_INPUT);
  for (const cut of CUTS) out = out.replace(cut, '');
  const whole = names.map((n) => String(n ?? '').trim()).filter((n) => n.length >= 3);
  const words = whole.flatMap((n) => n.split(/[\s,]+/)).filter((w) => w.length >= 3 && !PARTICLES.has(w.toLowerCase()));
  // Longer first, so "Ana García" is replaced before "Ana"; the boundaries keep ordinary words ("Anabel") intact.
  for (const n of [...new Set([...whole, ...words])].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escape(n)}(?![\\p{L}\\p{N}])`, 'giu'), '[PERSONA]');
  for (const [re, label] of PATTERNS) out = out.replace(re, label);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
