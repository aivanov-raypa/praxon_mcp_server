import { useState } from 'react';
import { Check, Copy, ExternalLink, FileText, Mail, Quote, Table2 } from 'lucide-react';

/**
 * Typed blocks of the chat (the server validates them, see src/engine/blocks.js): a citation of the source document, a table,
 * an email draft, a report, a record. One renderer per type; a type this version does not know renders nothing, so the server
 * can add types without breaking an older console. Links are checked again here: only https ever becomes a clickable address.
 */
export const safeHref = (v) => {
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
};

/**
 * A `registro` block with an `ancla` (text of the answer) becomes an inline link in the answer instead of a card, but only if the answer
 * really contains that text; otherwise it stays a card, so a link is never lost. Only https links get through.
 */
export function splitAnchors(blocks, text) {
  const links = [];
  const rest = [];
  for (const b of blocks) {
    if (b?.tipo === 'registro' && b.ancla && safeHref(b.enlace) && typeof text === 'string' && text.includes(b.ancla)) links.push({ texto: b.ancla, url: b.enlace, titulo: b.titulo });
    else rest.push(b);
  }
  return { links, rest };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The answer's text with each anchored fragment turned into a discreet link (dotted underline and a small arrow). */
export function LinkedText({ text, links }) {
  if (!links?.length) return text;
  const byText = new Map(links.map((l) => [l.texto, l]));
  const parts = text.split(new RegExp(`(${[...byText.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})`));
  return parts.map((part, i) => {
    const l = byText.get(part);
    return l ? (
      <a key={i} href={l.url} target="_blank" rel="noopener noreferrer" title={`Abrir: ${l.titulo}`} className="text-warn underline decoration-dotted underline-offset-2 hover:decoration-solid">
        {part}
        <ExternalLink className="ml-0.5 inline size-3 -translate-y-px opacity-70" aria-hidden />
      </a>
    ) : (
      part
    );
  });
}

const ORDERED = /^\s*\d+[.)]\s+/;
const BULLET = /^\s*[-*•]\s+/;

/** **bold** and `code` inside a line; the rest goes through LinkedText so record links keep working. */
function Inline({ text, links }) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <strong key={i} className="font-semibold"><LinkedText text={part.slice(2, -2)} links={links} /></strong>;
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) return <code key={i} className="rounded bg-ink/10 px-1 text-[0.85em]">{part.slice(1, -1)}</code>;
    return <LinkedText key={i} text={part} links={links} />;
  });
}

/** Parses the light formatting the assistant may use (paragraphs, numbered and dashed lists, bold) into blocks. */
export function parseRich(text) {
  const out = [];
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) out.push({ kind: 'p', lines: para });
    para = [];
  };
  for (const line of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const kind = ORDERED.test(line) ? 'ol' : BULLET.test(line) ? 'ul' : null;
    if (kind) {
      flush();
      if (!list || list.kind !== kind) {
        list = { kind, items: [] };
        out.push(list);
      }
      list.items.push(line.replace(kind === 'ol' ? ORDERED : BULLET, '').trim());
    } else if (!line.trim()) {
      flush();
      list = null;
    } else if (list && /^\s{2,}\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`; // continuation of a list item
    } else {
      list = null;
      para.push(line.trim());
    }
  }
  flush();
  return out;
}

/** The answer's text with its formatting (lists, bold) and its record links. */
export function RichText({ text, links }) {
  const blocks = parseRich(text);
  return blocks.map((b, i) =>
    b.kind === 'p' ? (
      <span key={i} className={`block whitespace-pre-line ${i ? 'mt-1.5' : ''}`}>
        <Inline text={b.lines.join('\n')} links={links} />
      </span>
    ) : (
      (() => {
        const Tag = b.kind;
        return (
          <Tag key={i} className={`${b.kind === 'ol' ? 'list-decimal' : 'list-disc'} space-y-0.5 pl-5 marker:text-warn ${i ? 'mt-1.5' : ''}`}>
            {b.items.map((it, k) => (
              <li key={k}>
                <Inline text={it} links={links} />
              </li>
            ))}
          </Tag>
        );
      })()
    ),
  );
}

const frame = 'animate-rise max-w-xl rounded-xl border border-line bg-panel/80 p-3 text-sm';

function OpenLink({ href, children }) {
  const url = safeHref(href);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 text-warn underline-offset-2 hover:underline">
      <ExternalLink className="size-3.5" aria-hidden />
      {children}
    </a>
  );
}

function Cita({ block }) {
  return (
    <figure className={`${frame} border-l-2 border-l-warn/70`}>
      <figcaption className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <Quote className="size-3.5 text-warn" aria-hidden />
        {block.n && <span className="rounded bg-warn/20 px-1.5 text-xs text-warn">[{block.n}]</span>}
        <span className="font-medium">{block.titulo}</span>
        {block.version && <span className="text-muted">v{block.version}</span>}
      </figcaption>
      <blockquote className="line-clamp-3 text-muted">{block.fragmento}</blockquote>
      {block.enlace && (
        <p className="mt-2">
          <OpenLink href={block.enlace}>Abrir documento</OpenLink>
        </p>
      )}
    </figure>
  );
}

function Tabla({ block, quitadas = null, onToggle = null }) {
  return (
    <div className={`${frame} overflow-x-auto`}>
      <p className="mb-2 flex items-center gap-2 font-medium">
        <Table2 className="size-3.5 text-warn" aria-hidden />
        {block.titulo}
      </p>
      <table className="w-full text-left">
        <thead>
          <tr className="text-xs text-muted">
            {onToggle && <th className="w-8 pb-1 font-normal"><span className="sr-only">Incluir</span></th>}
            {block.columnas.map((c) => (
              <th key={c} className="pr-4 pb-1 font-normal">{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.filas.map((fila, i) => {
            const fuera = quitadas?.has(i);
            return (
              <tr key={i} className={`border-t border-line/60 ${fuera ? 'text-muted line-through' : ''}`}>
                {onToggle && (
                  <td className="py-1 pr-2">
                    <input type="checkbox" checked={!fuera} onChange={() => onToggle(i)} aria-label={`Incluir la línea ${i + 1}`} className="accent-warn" />
                  </td>
                )}
                {fila.map((celda, j) => (
                  <td key={j} className="py-1 pr-4">{celda}</td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {block.nota && <p className="mt-2 text-xs text-muted">{block.nota}</p>}
    </div>
  );
}

const MAILTO_BODY_MAX = 1800; // longer drafts still copy whole; a mailto: link has a practical length limit

function Borrador({ block }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Para: ${block.para.join(', ')}\nAsunto: ${block.asunto}\n\n${block.cuerpo}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* no clipboard permission: nothing to do */
    }
  };
  const mailto = `mailto:${block.para.map(encodeURIComponent).join(',')}?subject=${encodeURIComponent(block.asunto)}&body=${encodeURIComponent(block.cuerpo.slice(0, MAILTO_BODY_MAX))}`;
  return (
    <div className={frame}>
      <p className="mb-2 flex items-center gap-2 font-medium">
        <Mail className="size-3.5 text-warn" aria-hidden />
        Borrador de correo
      </p>
      <dl className="space-y-0.5 text-muted">
        <div className="flex gap-2"><dt>Para</dt><dd className="text-ink">{block.para.join(', ') || '—'}</dd></div>
        <div className="flex gap-2"><dt>Asunto</dt><dd className="text-ink">{block.asunto || '—'}</dd></div>
      </dl>
      <p className="mt-2 whitespace-pre-wrap border-t border-line/60 pt-2">{block.cuerpo}</p>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={copy} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs hover:border-accent">
          {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
          {copied ? 'Copiado' : 'Copiar'}
        </button>
        <a href={mailto} className="inline-flex items-center gap-1.5 rounded-full border border-line px-3 py-1 text-xs hover:border-accent">
          <Mail className="size-3.5" aria-hidden />
          Abrir en el correo
        </a>
      </div>
    </div>
  );
}

function Informe({ block }) {
  return (
    <div className={frame}>
      <p className="flex items-center gap-2 font-medium">
        <FileText className="size-3.5 text-warn" aria-hidden />
        {block.titulo}
      </p>
      {block.resumen && <p className="mt-1 text-muted">{block.resumen}</p>}
      {block.enlace && (
        <p className="mt-2">
          <OpenLink href={block.enlace}>Abrir informe</OpenLink>
        </p>
      )}
    </div>
  );
}

function Registro({ block }) {
  return (
    <div className={`${frame} flex flex-wrap items-center gap-2`}>
      <span className="rounded bg-raised px-1.5 text-xs text-muted">{block.objeto}</span>
      <span className="font-medium">{block.titulo}</span>
      {block.enlace && <OpenLink href={block.enlace}>Abrir</OpenLink>}
    </div>
  );
}

const RENDERERS = { cita: Cita, tabla: Tabla, borrador: Borrador, informe: Informe, registro: Registro };

export function Block({ block }) {
  const Render = RENDERERS[block?.tipo];
  return Render ? <Render block={block} /> : null;
}

export function Blocks({ blocks }) {
  return (
    <div className="space-y-2">
      {blocks.map((b, i) => (
        <Block key={i} block={b} />
      ))}
    </div>
  );
}

const splitMails = (text) => text.split(/[,;]/).map((s) => s.trim()).filter(Boolean);

/**
 * What a proposal waiting for confirmation shows. If the server says it can be corrected, the draft's fields are inputs and the
 * table's lines have a checkbox; `onChange` receives ONLY what the person changed (or null), which goes back with the confirmation.
 */
export function ProposalEditor({ block, editable, onChange }) {
  const [borrador, setBorrador] = useState({ para: block.para?.join(', ') ?? '', asunto: block.asunto ?? '', cuerpo: block.cuerpo ?? '' });
  const [quitadas, setQuitadas] = useState(() => new Set());
  if (!editable || (block.tipo !== 'borrador' && block.tipo !== 'tabla')) return <Block block={block} />;

  if (block.tipo === 'tabla') {
    const toggle = (i) => {
      const next = new Set(quitadas);
      if (!next.delete(i)) next.add(i);
      setQuitadas(next);
      onChange(next.size ? { quitar: [...next].sort((a, b) => a - b) } : null);
    };
    return <Tabla block={block} quitadas={quitadas} onToggle={toggle} />;
  }

  const set = (field, value) => {
    const next = { ...borrador, [field]: value };
    setBorrador(next);
    const edicion = {};
    if (next.para !== block.para.join(', ')) edicion.para = splitMails(next.para);
    if (next.asunto !== block.asunto) edicion.asunto = next.asunto;
    if (next.cuerpo !== block.cuerpo) edicion.cuerpo = next.cuerpo;
    onChange(Object.keys(edicion).length ? edicion : null);
  };
  const input = 'w-full rounded-lg border border-line bg-deep/60 px-2.5 py-1.5 text-sm focus:border-accent/60 focus:outline-none';
  return (
    <div className={`${frame} space-y-2`}>
      <p className="flex items-center gap-2 font-medium">
        <Mail className="size-3.5 text-warn" aria-hidden />
        Borrador de correo: revísalo y corrígelo antes de confirmar
      </p>
      <label className="block text-xs text-muted">
        Para (separa con comas)
        <input className={input} value={borrador.para} onChange={(e) => set('para', e.target.value)} maxLength={600} />
      </label>
      <label className="block text-xs text-muted">
        Asunto
        <input className={input} value={borrador.asunto} onChange={(e) => set('asunto', e.target.value)} maxLength={200} />
      </label>
      <label className="block text-xs text-muted">
        Mensaje
        <textarea className={`${input} min-h-32`} value={borrador.cuerpo} onChange={(e) => set('cuerpo', e.target.value)} maxLength={6000} />
      </label>
    </div>
  );
}
