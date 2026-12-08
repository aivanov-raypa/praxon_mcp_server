import { z } from 'zod';
import { groupOf } from '../tools/groups.js';

/** Permission set (Salesforce) or group that opens each group of tools, for the console's detail. */
const GROUP_LABEL = {
  'sf-read': 'Praxon_Read',
  'sf-write': 'Praxon_Write',
  'sf-supervisor': 'Praxon_Supervisor',
};

const cut = (v, n) => (typeof v === 'string' && v.length > n ? `${v.slice(0, n)}…` : v);

function typeOf(s) {
  if (s.enum) return 'lista';
  if (s.const !== undefined) return 'valor fijo';
  const t = Array.isArray(s.type) ? s.type.filter((x) => x !== 'null')[0] : s.type;
  if (s.format === 'date') return 'fecha';
  if (s.format === 'email') return 'email';
  if (t === 'array') return `lista de ${typeOf(s.items ?? {})}`;
  return { string: 'texto', integer: 'entero', number: 'número', boolean: 'sí/no', object: 'objeto' }[t] ?? t ?? 'cualquiera';
}

function limits(s) {
  const out = [];
  if (s.minLength !== undefined || s.maxLength !== undefined) out.push(`${s.minLength ?? 0}–${s.maxLength ?? '∞'} caracteres`);
  if (s.minimum !== undefined || s.maximum !== undefined) out.push(`${s.minimum ?? '−∞'}–${s.maximum ?? '∞'}`);
  if (s.minItems !== undefined || s.maxItems !== undefined) out.push(`${s.minItems ?? 0}–${s.maxItems ?? '∞'} elementos`);
  if (s.pattern) out.push('formato restringido');
  return out.join(', ');
}

function walk(schema, required, prefix, out, depth) {
  for (const [key, s] of Object.entries(schema.properties ?? {})) {
    const name = prefix + key;
    if (s.type === 'object' && s.properties && depth < 2) {
      out.push({ name, type: 'objeto', required: required.includes(key), description: cut(s.description, 200) ?? '', limits: '', options: [] });
      walk(s, s.required ?? [], `${name}.`, out, depth + 1);
      continue;
    }
    out.push({
      name,
      type: typeOf(s),
      required: required.includes(key),
      description: cut(s.description, 200) ?? '',
      limits: limits(s),
      options: Array.isArray(s.enum) ? s.enum.slice(0, 30).map(String) : [],
      ...(s.default !== undefined && { default: String(s.default) }),
    });
  }
}

/** Parameters of a tool as the model sees them (from its input schema), flattened to two levels. */
export function paramsOf(tool) {
  try {
    const json = z.toJSONSchema(tool.input, { io: 'input' });
    const out = [];
    walk(json, json.required ?? [], '', out, 0);
    return out;
  } catch {
    return [];
  }
}

/** Everything the console shows about a tool besides its name and description. Plain data, no secrets. */
export function detailOf(tool) {
  const group = groupOf(tool);
  return {
    params: paramsOf(tool),
    group,
    permission: GROUP_LABEL[group] ?? null,
    confirms: tool.risk === 'write',
    editable: typeof tool.applyEdit === 'function',
    ...(tool.meta && { via: tool.meta.via, objects: tool.meta.objects ?? [], writes: tool.meta.writes ?? [], note: tool.meta.note ?? '' }),
  };
}
