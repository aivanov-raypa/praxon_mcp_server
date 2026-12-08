import { describe, expect, it } from 'vitest';
import { detailOf, paramsOf } from '../../src/admin/tool_detail.js';
import { createSalesforceConnector } from '../../src/connectors/salesforce/index.js';
import { FakeSalesforce } from '../../src/connectors/salesforce/fake.js';
import { SF_TOOL_META } from '../../src/connectors/salesforce/tool_meta.js';
import { CASE_FIELDS } from '../../src/connectors/salesforce/tools/write.js';

const tools = createSalesforceConnector({ client: new FakeSalesforce() }).tools;
const tool = (n) => tools.find((t) => t.name === `salesforce_${n}`);

describe('tool detail for the console', () => {
  it('lists the parameters with type, required and options, flattening nested objects', () => {
    const p = paramsOf(tool('update_case_fields'));
    expect(p.find((x) => x.name === 'expectedStatus')?.required).toBe(true);
    const f = p.find((x) => x.name === 'fields.Intervention_Type__c');
    expect(f.type).toBe('lista');
    expect(f.options).toContain('No');
  });

  it('says who can use it, whether it confirms and what it writes', () => {
    const w = detailOf(tool('update_case_fields'));
    expect(w).toMatchObject({ group: 'sf-write', permission: 'Praxon_Write', confirms: true });
    expect(w.writes).toContain('Case.SATNotes__c');
    expect(detailOf(tool('assign_case')).permission).toBe('Praxon_Supervisor');
    const r = detailOf(tool('get_case_overview'));
    expect(r).toMatchObject({ confirms: false, group: 'sf-read' });
    expect(r.via).toContain('PraxonApi');
  });

  it('every Salesforce tool has metadata, and the field list of update_case_fields mirrors the closed list', () => {
    for (const t of tools) expect(SF_TOOL_META[t.name.replace('salesforce_', '')], t.name).toBeDefined();
    expect(SF_TOOL_META.update_case_fields.writes).toHaveLength(Object.keys(CASE_FIELDS).length);
    for (const t of tools.filter((x) => x.risk === 'write')) expect(SF_TOOL_META[t.name.replace('salesforce_', '')].writes?.length, t.name).toBeGreaterThan(0);
  });

  it('does not break with a tool without a schema', () => {
    expect(paramsOf({ name: 'x', input: null })).toEqual([]);
  });
});
