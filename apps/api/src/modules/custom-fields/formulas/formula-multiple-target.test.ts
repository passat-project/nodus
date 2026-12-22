import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';
import { validateFormula } from '@nodus/formula-engine';

import { FormulaApiService } from './formula-api.service.js';

/** Проверяет проброс `targetFieldMultiple` для множественных атрибутов и слотов `coexecutors`/`observers` (#1748). */
describe('FormulaApiService: targetFieldMultiple (#1748)', () => {
  const fieldId = '00000000-0000-4000-8000-0000000000aa';
  const multiFieldAst: FormulaNode = {
    kind: 'field',
    number: 7,
    source: { kind: 'self' },
  };

  function makeService(multiple: boolean) {
    const def = {
      id: fieldId,
      number: 7,
      type: 'user',
      settings: multiple ? { multiple: true } : {},
      bindings: [],
    };
    const snapshot = {
      byId: new Map([[fieldId, def]]),
      byNumber: new Map([[7, def]]),
      meta: {
        byNumber: new Map([
          [7, { number: 7, type: 'user' as const, multiple, dictionaryId: null }],
        ]),
      },
      bindingFormulas: new Map(),
    };
    const materialize = vi.fn(async (_def: unknown, value: unknown) => value);
    const service = new FormulaApiService(
      { snapshot: vi.fn(async () => snapshot) } as never,
      {
        build: vi.fn(async () => ({
          overflowed: false,
          resolver: { single: () => ({ value: () => ['u-1', 'u-2'] }), select: () => [] },
        })),
        record: vi.fn(),
      } as never,
      { materialize } as never,
      {
        validate: vi.fn((ast, opts) => validateFormula(ast, opts)),
        evaluate: vi.fn(() => ({ value: ['u-1', 'u-2'], error: null })),
        inferType: vi.fn(),
        extractDeps: vi.fn(),
      } as never,
    );
    return { service, materialize };
  }

  it('validate принимает list-формулу для множественного атрибута user (settings.multiple: true)', async () => {
    const { service } = makeService(true);
    const res = await service.validate({
      ast: multiFieldAst,
      hostKind: 'task',
      targetFieldId: fieldId,
    });
    expect(res.ok).toBe(true);
    expect(res.type).toBe('list');
  });

  it('validate и evaluate поддерживают системный множественный слот (targetType + targetMultiple: true)', async () => {
    const { service, materialize } = makeService(true);
    const val = await service.validate({
      ast: multiFieldAst,
      hostKind: 'task',
      targetType: 'user',
      targetMultiple: true,
    });
    expect(val.ok).toBe(true);

    const evalRes = await service.evaluate(
      {
        ast: multiFieldAst,
        targetType: 'user',
        targetMultiple: true,
        context: { hostKind: 'task', hostId: '00000000-0000-4000-8000-0000000000bb' },
      },
      { id: 'u-0', permissions: [] } as never,
    );
    expect(evalRes.error).toBeNull();
    expect(evalRes.value).toEqual(['u-1', 'u-2']);
    expect(materialize).toHaveBeenCalledWith({ type: 'user', settings: { multiple: true } }, [
      'u-1',
      'u-2',
    ]);
  });
});
