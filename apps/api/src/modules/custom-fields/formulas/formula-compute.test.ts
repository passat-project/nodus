import { describe, expect, it, vi } from 'vitest';
import type { FormulaNode } from '@nodus/contracts';
import { evaluate } from '@nodus/formula-engine';

import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import { computeFormula } from './formula-compute.js';
import type { FormulaContext } from './formula-context.service.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

const FIELD_TEXT = '10000000-0000-4000-8000-000000000001';
const FIELD_NUM = '10000000-0000-4000-8000-000000000002';

const engine = { evaluate } as unknown as FormulaEngine;
const dictionaries = {
  dictionaryRefs: vi.fn(async () => []),
  itemRefs: vi.fn(async () => []),
  activeItemRef: vi.fn(async () => null),
  itemsOf: vi.fn(async () => []),
  dictionaryIdByCode: vi.fn(async () => null),
  activeItemByCode: vi.fn(async () => null),
} as unknown as DictionaryReader;
const valuesService = new FormulaValuesService(dictionaries);

function makeSnapshot(type: 'text' | 'long_text' | 'link' | 'number' | 'bool', id = FIELD_TEXT) {
  return {
    byId: new Map([[id, { id, number: 10, type, settings: {} }]]),
  } as unknown as FormulaRegistrySnapshot;
}

function makeContext(selfValues: Record<number, unknown>): FormulaContext {
  return {
    overflowed: false,
    resolver: {
      single: () => ({
        value: (n: number) => (selfValues[n] as never) ?? undefined,
      }),
      many: () => [],
    },
  } as unknown as FormulaContext;
}

/** Юнит-тесты `computeFormula`: пустой результат текстовой склейки без `type_mismatch` (#1919). */
describe('computeFormula: текстовая склейка на пустых полях (#1919)', () => {
  const concatAst: FormulaNode = {
    kind: 'op',
    op: 'concat',
    args: [
      { kind: 'field', source: { kind: 'self' }, number: 1 },
      { kind: 'literal', value: '-' },
      { kind: 'field', source: { kind: 'self' }, number: 2 },
    ],
  };

  it('возвращает чистое пустое значение без type_mismatch, когда все операнды склейки пусты', async () => {
    for (const type of ['text', 'long_text', 'link'] as const) {
      const result = await computeFormula({
        ast: concatAst,
        context: makeContext({}),
        snapshot: makeSnapshot(type),
        fieldId: FIELD_TEXT,
        engine,
        values: valuesService,
      });
      expect(result).toEqual({ value: null, error: null });
    }
  });

  it('возвращает склеенный текст, когда исходные поля заполнены', async () => {
    const result = await computeFormula({
      ast: concatAst,
      context: makeContext({ 1: 'АР', 2: '01' }),
      snapshot: makeSnapshot('text'),
      fieldId: FIELD_TEXT,
      engine,
      values: valuesService,
    });
    expect(result).toEqual({ value: 'АР-01', error: null });
  });

  it('по-прежнему возвращает type_mismatch для несовместимого непустого значения', async () => {
    const result = await computeFormula({
      ast: { kind: 'literal', value: 'не число' },
      context: makeContext({}),
      snapshot: makeSnapshot('number', FIELD_NUM),
      fieldId: FIELD_NUM,
      engine,
      values: valuesService,
    });
    expect(result.value).toBeNull();
    expect(result.error?.code).toBe('type_mismatch');
  });
});
