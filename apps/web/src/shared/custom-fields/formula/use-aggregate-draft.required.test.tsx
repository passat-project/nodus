// @vitest-environment jsdom
import type { CustomFieldDefinition, FormulaAggregate } from '@nodus/contracts';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useAggregateDraft } from './use-aggregate-draft.js';

const DEF = {
  id: 'a0000000-0000-4000-8000-000000000002',
  number: 29,
  type: 'number',
  name: 'Часы',
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: false,
  },
  sortOrder: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
} as CustomFieldDefinition;

afterEach(cleanup);

/** Обязательное условие для агрегатов `every` и `some` (#1919). */
describe('useAggregateDraft: every / some (#1919)', () => {
  it.each(['every', 'some'] as const)(
    'для %s условие активно автоматически и вставляется в AST без ручного переключения чекбокса',
    (fn) => {
      const onApply = vi.fn();
      const { result } = renderHook(() =>
        useAggregateDraft({
          open: true,
          initial: null,
          hostKind: 'task',
          definitions: [DEF],
          kinds: [],
          onApply,
        }),
      );
      act(() => result.current.setFn(fn));
      expect(result.current.needsFilter).toBe(true);
      expect(result.current.filterEnabled).toBe(true);

      act(() => {
        result.current.setFilterNumber('29');
        result.current.setFilterOperator('gt');
        result.current.setFilterValue('0');
      });
      act(() => result.current.apply());

      const aggregate = onApply.mock.calls[0]?.[0] as FormulaAggregate;
      expect(aggregate).toEqual({
        kind: 'aggregate',
        from: { kind: 'related', selector: { kind: 'subtasks' } },
        fn,
        filter: {
          kind: 'op',
          op: 'gt',
          args: [
            { kind: 'field', source: { kind: 'self' }, number: 29 },
            { kind: 'literal', value: 0 },
          ],
        },
      });
    },
  );
});
