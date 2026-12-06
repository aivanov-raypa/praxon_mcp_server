import { describe, expect, it } from 'vitest';
import { SalesforceError } from '../../../src/connectors/salesforce/errors.js';
import { soqlId, soqlLike, soqlOneOf, soqlString } from '../../../src/connectors/salesforce/soql.js';

describe('soql helpers', () => {
  it('accepts 15 and 18 character ids and rejects anything else', () => {
    expect(soqlId('500xx000000abcd')).toBe('500xx000000abcd');
    expect(soqlId(' 500xx000000abcdAAA ')).toBe('500xx000000abcdAAA');
    for (const bad of ["500' OR Id != '", '500xx000000abc', '', null, '500xx000000abcd; DELETE', '500xx000000abcdAAAA']) {
      expect(() => soqlId(bad)).toThrow(SalesforceError);
    }
  });
  it('escapes quotes and backslashes in string literals', () => {
    expect(soqlString("O'Brien")).toBe("'O\\'Brien'");
    expect(soqlString("x' OR Name != '")).toBe("'x\\' OR Name != \\''");
    expect(soqlString('a\\')).toBe("'a\\\\'");
  });
  it('a quote can never end the literal (checked on hostile input)', () => {
    for (const hostile of ["'", "\\'", "\\\\'", "x\\' or 1=1 --", "'; select Id from User --"]) {
      const lit = soqlString(hostile);
      const inner = lit.slice(1, -1);
      // every quote inside is preceded by an odd number of backslashes (escaped)
      for (const m of inner.matchAll(/(\\*)'/g)) expect(m[1].length % 2).toBe(1);
      expect(lit.startsWith("'") && lit.endsWith("'")).toBe(true);
    }
  });
  it('drops control characters and cuts long values', () => {
    expect(soqlString('a\nb\u0000c')).toBe("'a b c'");
    expect(soqlString('x'.repeat(500), 10)).toBe(`'${'x'.repeat(10)}'`);
  });
  it('escapes LIKE wildcards so the user cannot widen a search', () => {
    expect(soqlLike('50%_off')).toBe("'%50\\%\\_off%'");
    expect(soqlLike("it's")).toBe("'%it\\'s%'");
  });
  it('only lets values of a closed list through', () => {
    expect(soqlOneOf('Alta', ['Alta', 'Baja'])).toBe('Alta');
    expect(() => soqlOneOf('Alta; DROP', ['Alta', 'Baja'])).toThrow(SalesforceError);
  });
});
