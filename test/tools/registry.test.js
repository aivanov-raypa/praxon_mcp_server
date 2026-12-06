import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ToolRegistry, defineTool } from '../../src/tools/registry.js';

const base = { connector: 'x', description: 'd', input: z.object({}), execute: async () => ({}) };

describe('ToolRegistry', () => {
  it('rejects critical or irreversible tools', () => {
    for (const risk of ['critical', 'irreversible', 'admin', undefined]) {
      expect(() => new ToolRegistry().register(defineTool({ ...base, name: 'desplegar', risk }))).toThrow(/no permitido por voz/);
    }
  });
  it('requires summarize on write tools', () => {
    expect(() => new ToolRegistry().register(defineTool({ ...base, name: 'borrar_cosas', risk: 'write' }))).toThrow(/summarize/);
  });
  it('does not allow duplicates and prefixes with the connector', () => {
    const r = new ToolRegistry().register(defineTool({ ...base, name: 'listar', risk: 'read' }));
    expect(r.get('x_listar')).toBeDefined();
    expect(() => r.register(defineTool({ ...base, name: 'listar', risk: 'read' }))).toThrow(/duplicada/);
  });
  it('generates the schema for the model without $schema', () => {
    const r = new ToolRegistry().register(defineTool({ ...base, name: 'listar', risk: 'read', input: z.object({ n: z.number().optional() }) }));
    const [t] = r.forModel();
    expect(t.name).toBe('x_listar');
    expect(t.input_schema.type).toBe('object');
    expect(t.input_schema.$schema).toBeUndefined();
  });
});
