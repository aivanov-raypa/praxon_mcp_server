/** Splits a document into passages for the search: by paragraphs up to `max` characters; a longer paragraph is cut with an overlap. */
export function splitText(text, { max = 900, overlap = 120 } = {}) {
  const paragraphs = String(text ?? '').replace(/\r\n/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  const flush = () => {
    if (current) chunks.push(current);
    current = '';
  };
  for (const p of paragraphs) {
    if (p.length > max) {
      flush();
      for (let i = 0; i < p.length; i += max - overlap) {
        chunks.push(p.slice(i, i + max).trim());
        if (i + max >= p.length) break;
      }
    } else if (current && current.length + 2 + p.length > max) {
      flush();
      current = p;
    } else {
      current = current ? `${current}\n\n${p}` : p;
    }
  }
  flush();
  return chunks.filter(Boolean);
}
