import { z } from 'zod';

/**
 * Single tool registry. It is the only gate between the model and RAYPA's systems.
 *
 * Risk levels allowed by voice:
 *   read  -> always runs.
 *   write -> modifies real data: requires summarize() and explicit user confirmation.
 *   local -> only touches Praxon's own data (reminders, undo): runs without confirmation and is audited.
 *         Never offered to the automatic review (it only sees MyRAYPA and GitHub read tools).
 * Anything irreversible or critical (merge, deploy, production) CANNOT be registered: it is only done from the desk.
 * Exception decided for OKR: approving, closing and deleting drafts, always with reinforced confirmation and MyRAYPA permissions.
 */
export const RISKS = ['read', 'write', 'local'];

/** Creates a tool with the name prefixed by its connector: myraypa_listar_tickets. */
export function defineTool({ connector, name, ...rest }) {
  return { name: `${connector}_${name}`, connector, ...rest };
}

export class ToolRegistry {
  #tools = new Map();
  #control = null;

  /** Control of disabled tools (see tools/control.js). */
  setControl(control) {
    this.#control = control;
    return this;
  }

  isDisabled(name) {
    if (this.#control?.isDisabled(name)) return true;
    const connector = this.#tools.get(name)?.connector;
    return Boolean(connector && this.#control?.isConnectorDisabled?.(connector));
  }

  /** True when the whole connection was switched off (as opposed to individual tools). */
  isConnectorDisabled(connector) {
    return Boolean(this.#control?.isConnectorDisabled?.(connector));
  }

  /** The connectors that have tools: [{ name, tools: [tool, ...] }], in registration order. */
  connectors() {
    const by = new Map();
    for (const t of this.#tools.values()) {
      if (!t.connector) continue;
      if (!by.has(t.connector)) by.set(t.connector, []);
      by.get(t.connector).push(t);
    }
    return [...by].map(([name, tools]) => ({ name, tools }));
  }

  register(tool) {
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(tool.name ?? '')) throw new Error(`Nombre de herramienta no valido: ${tool.name}`);
    if (this.#tools.has(tool.name)) throw new Error(`Herramienta duplicada: ${tool.name}`);
    if (!RISKS.includes(tool.risk)) {
      throw new Error(`${tool.name}: riesgo "${tool.risk}" no permitido por voz (solo ${RISKS.join(' o ')}).`);
    }
    if (typeof tool.description !== 'string' || !tool.description) throw new Error(`${tool.name}: falta la descripcion`);
    if (!(tool.input instanceof z.ZodObject)) throw new Error(`${tool.name}: input debe ser un z.object`);
    if (typeof tool.execute !== 'function') throw new Error(`${tool.name}: falta execute`);
    if (tool.risk === 'write' && typeof tool.summarize !== 'function') {
      throw new Error(`${tool.name}: una herramienta de escritura necesita summarize() para la confirmacion`);
    }
    this.#tools.set(tool.name, tool);
    return this;
  }

  /** Registers all the tools of a connector: { name, tools: [...] }. */
  registerConnector(connector) {
    for (const tool of connector.tools) this.register(tool);
    return this;
  }

  get(name) {
    return this.#tools.get(name);
  }

  list() {
    return [...this.#tools.values()];
  }

  /** Definitions in the model API's tool format. `filter` limits which ones are offered. */
  forModel(filter = () => true) {
    return this.list().filter((t) => !this.isDisabled(t.name)).filter(filter).map((t) => {
      const { $schema, ...input_schema } = z.toJSONSchema(t.input, { io: 'input' });
      return { name: t.name, description: t.description, input_schema };
    });
  }
}
