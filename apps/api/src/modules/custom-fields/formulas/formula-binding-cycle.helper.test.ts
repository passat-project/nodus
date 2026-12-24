import { describe, expect, it } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';

import type { FormulaEngine } from '../ports/formula-engine.port.js';
import { findBindingFormulaCycle } from './formula-binding-cycle.helper.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

describe('findBindingFormulaCycle (W3-03)', () => {
  it('находит самоссылку и многошаговый цикл A <-> B, пропускает ацикличный граф', () => {
    const snapshot = {
      byId: new Map([
        ['f1', { id: 'f1', number: 1 }],
        ['f2', { id: 'f2', number: 2 }],
      ]),
    } as unknown as FormulaRegistrySnapshot;
    const fieldAst = (num: number): FormulaNode => ({
      kind: 'field',
      source: { kind: 'self' },
      number: num,
      name: `F${num}`,
    });
    const engine = {
      extractDeps: (ast: FormulaNode) =>
        ast.kind === 'field' ? [{ kind: 'value', number: ast.number }] : [],
    } as unknown as FormulaEngine;

    expect(
      findBindingFormulaCycle([{ definitionId: 'f1', ast: fieldAst(1) }], snapshot, engine),
    ).toEqual(['f1', 'f1']);
    expect(
      findBindingFormulaCycle(
        [
          { definitionId: 'f1', ast: fieldAst(2) },
          { definitionId: 'f2', ast: fieldAst(1) },
        ],
        snapshot,
        engine,
      ),
    ).toEqual(['f1', 'f2', 'f1']);
    expect(
      findBindingFormulaCycle(
        [
          { definitionId: 'f1', ast: { kind: 'literal', value: 1 } },
          { definitionId: 'f2', ast: fieldAst(1) },
        ],
        snapshot,
        engine,
      ),
    ).toBeNull();
  });
});
