import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, FilterGroup, ListFilter } from '@nodus/contracts';

import { resolveVisibleRefIdsForFilters } from './filter-ref-visibility.helper.js';
import type { ListCfDef } from './list-ext-sql.js';

const USER = { id: 'u-1', permissions: [] } as unknown as AuthUser;
const TASK_FIELD = '11111111-1111-4111-8111-111111111111';
const LETTER_FIELD = '22222222-2222-4222-8222-222222222222';
const VISIBLE_TASK = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HIDDEN_TASK = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const VISIBLE_LETTER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

/** Unit-тесты батч-проверки видимости ссылочных UUID в фильтрах списков. */
describe('resolveVisibleRefIdsForFilters', () => {
  const defs = new Map<string, ListCfDef>([
    [TASK_FIELD, { id: TASK_FIELD, type: 'task', settings: {} }],
    [LETTER_FIELD, { id: LETTER_FIELD, type: 'letter', settings: {} }],
  ]);

  it('не вызывает refsMany, если в фильтрах нет ссылочных UUID', async () => {
    const refsMany = vi.fn();
    const res = await resolveVisibleRefIdsForFilters({ refsMany }, defs, USER, [
      { kind: 'field', field: `cf.${TASK_FIELD}`, op: 'filled' },
    ]);
    expect(res).toEqual({});
    expect(refsMany).not.toHaveBeenCalled();
  });

  it('возвращает только видимые UUID из ListFilter и FilterGroup, отсеивая скрытые (name === null)', async () => {
    const refsMany = vi.fn(async () => [
      {
        kind: 'task' as const,
        id: VISIBLE_TASK,
        name: 'Задача 1',
        avatarUrl: null,
        archived: false,
      },
      {
        kind: 'task' as const,
        id: HIDDEN_TASK,
        name: null,
        avatarUrl: null,
        archived: false,
      },
      {
        kind: 'letter' as const,
        id: VISIBLE_LETTER,
        name: 'Вх-1',
        avatarUrl: null,
        archived: false,
      },
    ]);
    const filter: ListFilter = [
      {
        kind: 'field',
        field: `cf.${TASK_FIELD}`,
        op: 'in_any',
        value: [VISIBLE_TASK, HIDDEN_TASK],
      },
    ];
    const tree: FilterGroup = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'rule',
          field: `cf.${LETTER_FIELD}`,
          op: 'eq',
          value: VISIBLE_LETTER,
        },
      ],
    };

    const res = await resolveVisibleRefIdsForFilters({ refsMany }, defs, USER, filter, [tree]);
    expect(refsMany).toHaveBeenCalledTimes(1);
    expect([...(res.task ?? [])]).toEqual([VISIBLE_TASK]);
    expect([...(res.letter ?? [])]).toEqual([VISIBLE_LETTER]);
  });

  it('fail-closed: при отсутствии порта refsMany возвращает пустые множества для затронутых типов', async () => {
    const res = await resolveVisibleRefIdsForFilters(undefined, defs, USER, [
      { kind: 'field', field: `cf.${TASK_FIELD}`, op: 'eq', value: HIDDEN_TASK },
    ]);
    expect(res.task).toBeInstanceOf(Set);
    expect(res.task?.size).toBe(0);
  });
});
