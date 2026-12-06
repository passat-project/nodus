import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import { tokensToAst } from './formula-parser.js';
import { astToTokens, registryLookupChipLabel } from './formula-text.js';

describe('Formula registry_lookup round-trip (#636)', () => {
  it('сохраняет AST узла ВПР через плашку без потерь при round-trip', () => {
    const ast: FormulaNode = {
      kind: 'op',
      op: 'mul',
      args: [
        { kind: 'field', source: { kind: 'self' }, number: 10 },
        {
          kind: 'registry_lookup',
          registryId: '11111111-1111-4111-8111-111111111111',
          mode: 'interval',
          lookup: { kind: 'field', source: { kind: 'self' }, number: 11 },
          matchAttr: 20,
          upperAttr: 21,
          returnAttr: 22,
          scope: 'all',
        },
      ],
    };

    const tokens = astToTokens(ast);
    const chip = tokens.find((t) => t.type === 'registry_lookup');
    expect(chip).toBeDefined();
    expect(registryLookupChipLabel(chip!)).toBe('ВПР · #20 → #22');

    const parsed = tokensToAst(tokens);
    expect(parsed.error).toBeNull();
    expect(parsed.ast).toEqual(ast);
  });
});
