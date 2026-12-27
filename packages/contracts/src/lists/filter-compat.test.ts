import { describe, expect, it } from 'vitest';

import type { ConditionPredicate } from '../workflows/condition-query.js';
import {
  BUILTIN_EMPLOYEE_ACTIVE_ID,
  BUILTIN_EMPLOYEE_ACTIVE_TREE,
  BUILTIN_TASK_RECENT_14D_ID,
  BUILTIN_TASK_RECENT_14D_TREE,
  FILTER_LIMITS,
  actorTokenKey,
  actorTokenSchema,
  addCalendarDays,
  betweenValueSchema,
  builtinFilterTreeById,
  companyDayRangeToUtc,
  countFilterRules,
  createListExportBodySchema,
  createSavedViewBodySchema,
  effectiveFilterTree,
  extractActorTokens,
  filterGroupSchema,
  filterTreeBodySchema,
  filterTreeQueryParam,
  isActorToken,
  isTaskTypeJournalViewKey,
  isValidBuiltinFilterId,
  legacyPredicatesToFilterTree,
  normalizeFilterTree,
  relativeDateValueSchema,
  resolveRelativeDateRange,
  startOfCompanyDayUtc,
  systemBuiltinDefaultForViewKey,
  taskJournalViewKey,
} from '../index.js';

/** Тестовые UUID для сущностей и субъектов. */
const UUID_1 = '00000000-0000-4000-8000-000000000001';
const UUID_2 = '00000000-0000-4000-8000-000000000002';

describe('relative-date: вычисление всех пресетов и DST (#1319)', () => {
  /** Базовый момент: 2026-01-15 10:00 Minsk (четверг, проверка перехода года для last_month). */
  const nowJan = new Date('2026-01-15T07:00:00.000Z');
  const tz = 'Europe/Minsk';

  it('корректно вычисляет все 10 пресетов относительных дат', () => {
    expect(resolveRelativeDateRange({ preset: 'today' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-15',
      toDay: '2026-01-15',
    });
    expect(resolveRelativeDateRange({ preset: 'yesterday' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-14',
      toDay: '2026-01-14',
    });
    expect(resolveRelativeDateRange({ preset: 'tomorrow' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-16',
      toDay: '2026-01-16',
    });
    expect(resolveRelativeDateRange({ preset: 'this_week' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-12',
      toDay: '2026-01-18',
    });
    expect(resolveRelativeDateRange({ preset: 'last_week' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-05',
      toDay: '2026-01-11',
    });
    expect(resolveRelativeDateRange({ preset: 'next_week' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-19',
      toDay: '2026-01-25',
    });
    expect(resolveRelativeDateRange({ preset: 'this_month' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-01',
      toDay: '2026-01-31',
    });
    expect(resolveRelativeDateRange({ preset: 'last_month' }, nowJan, tz)).toMatchObject({
      fromDay: '2025-12-01',
      toDay: '2025-12-31',
    });
    expect(resolveRelativeDateRange({ preset: 'last_n_days', days: 5 }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-11',
      toDay: '2026-01-15',
    });
    expect(resolveRelativeDateRange({ preset: 'last_n_days' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-15',
      toDay: '2026-01-15',
    });
    expect(resolveRelativeDateRange({ preset: 'next_n_days', days: 3 }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-15',
      toDay: '2026-01-17',
    });
    expect(resolveRelativeDateRange({ preset: 'next_n_days' }, nowJan, tz)).toMatchObject({
      fromDay: '2026-01-15',
      toDay: '2026-01-15',
    });
  });

  it('учитывает воскресенье (isoWeekday=7), переход через DST и границы суток', () => {
    // 2026-03-08 — воскресенье, переход на летнее время в America/New_York
    const sun = new Date('2026-03-08T15:00:00.000Z');
    const week = resolveRelativeDateRange({ preset: 'this_week' }, sun, 'America/New_York');
    expect(week.fromDay).toBe('2026-03-02');
    expect(week.toDay).toBe('2026-03-08');
    expect(addCalendarDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(startOfCompanyDayUtc('2026-03-09', 'America/New_York').toISOString()).toBe(
      '2026-03-09T04:00:00.000Z',
    );
    const range = companyDayRangeToUtc('2026-03-08', '2026-03-08', 'America/New_York');
    expect(range.toUtc.getTime() - range.fromUtc.getTime()).toBe(23 * 3_600_000);
  });
});

describe('filter-compat: предикаты, системные дефолты и реестр пресетов (#1319)', () => {
  it('конвертирует все виды ConditionPredicate в правила FilterGroup', () => {
    const cfKey = `cf.${UUID_1}` as const;
    const predicates: ConditionPredicate[] = [
      { kind: 'type_is', typeId: UUID_1 },
      { kind: 'type_in', typeIds: [UUID_1, UUID_2] },
      { kind: 'stage_is', stageId: UUID_1 },
      { kind: 'system_state', state: 'active' },
      { kind: 'outcome', outcome: 'success' },
      { kind: 'result_issued' },
      { kind: 'field', field: cfKey, op: 'filled' },
      { kind: 'field', field: cfKey, op: 'not_filled' },
      { kind: 'field', field: cfKey, op: 'eq', value: null },
      { kind: 'field', field: cfKey, op: 'in_any', value: [] },
      { kind: 'field', field: cfKey, op: 'in_any', value: [UUID_1] },
      { kind: 'field', field: cfKey, op: 'in_any', value: UUID_2 },
      { kind: 'field', field: cfKey, op: 'eq', value: [] },
      { kind: 'field', field: cfKey, op: 'eq', value: [UUID_1, UUID_2] },
      { kind: 'field', field: cfKey, op: 'ne', value: [UUID_1] },
      { kind: 'field', field: cfKey, op: 'gte', value: 42 },
    ];

    const taskTree = legacyPredicatesToFilterTree(predicates);
    expect(taskTree.logic).toBe('and');
    expect(taskTree.items).toEqual([
      { kind: 'rule', field: 'type', op: 'eq', value: UUID_1 },
      { kind: 'rule', field: 'type', op: 'in', value: [UUID_1, UUID_2] },
      { kind: 'rule', field: 'stage', op: 'eq', value: UUID_1 },
      { kind: 'rule', field: 'systemState', op: 'eq', value: 'active' },
      { kind: 'rule', field: 'outcome', op: 'eq', value: 'success' },
      { kind: 'rule', field: 'resultIssued', op: 'eq', value: true },
      { kind: 'rule', field: cfKey, op: 'not_empty' },
      { kind: 'rule', field: cfKey, op: 'empty' },
      { kind: 'rule', field: cfKey, op: 'in', value: [UUID_1] },
      { kind: 'rule', field: cfKey, op: 'in', value: [UUID_2] },
      { kind: 'rule', field: cfKey, op: 'in', value: [UUID_1, UUID_2] },
      { kind: 'rule', field: cfKey, op: 'not_in', value: [UUID_1] },
      { kind: 'rule', field: cfKey, op: 'gte', value: 42 },
    ]);

    const folderTree = legacyPredicatesToFilterTree(
      [{ kind: 'type_in', typeIds: [UUID_1] }],
      'folder',
    );
    expect(folderTree.items[0]).toMatchObject({ field: 'kind', op: 'in', value: [UUID_1] });
  });

  it('возвращает effectiveFilterTree, systemBuiltinDefaultForViewKey и builtinFilterTreeById', () => {
    const customTree = {
      kind: 'group' as const,
      logic: 'or' as const,
      items: [{ kind: 'rule' as const, field: 'title', op: 'contains' as const, value: 'акт' }],
    };
    expect(effectiveFilterTree({ entity: 'task', filter: [], filterTree: customTree })).toEqual(
      customTree,
    );
    expect(
      effectiveFilterTree({
        entity: 'task',
        filter: [{ kind: 'system_state', state: 'closed' }],
      }),
    ).toMatchObject({ items: [{ field: 'systemState', op: 'eq', value: 'closed' }] });

    const taskViewKeys = [
      'tasks.list',
      'tasks.kanban',
      taskJournalViewKey('list', UUID_1),
      taskJournalViewKey('kanban', UUID_2),
      'projects.tasks',
      'projects.kanban',
      'project.tasks.list',
      'project.tasks.kanban',
      'directory.tasks',
    ];
    for (const vk of taskViewKeys) {
      expect(systemBuiltinDefaultForViewKey(vk)).toBe(BUILTIN_TASK_RECENT_14D_ID);
    }
    const uuidHex = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
    expect(taskJournalViewKey('list')).toBe('tasks.list');
    expect(taskJournalViewKey('kanban')).toBe('tasks.kanban');
    expect(taskJournalViewKey('list', UUID_1)).toBe(`tasks.list.type.${UUID_1}`);
    expect(taskJournalViewKey('list', uuidHex.toUpperCase())).toBe(`tasks.list.type.${uuidHex}`);
    expect(taskJournalViewKey('list', 'not-a-uuid')).toBe('tasks.list');
    expect(taskJournalViewKey('kanban', UUID_2)).toBe(`tasks.kanban.type.${UUID_2}`);
    expect(isTaskTypeJournalViewKey(`tasks.list.type.${UUID_1}`)).toBe(true);
    expect(isTaskTypeJournalViewKey(`tasks.list.type.${uuidHex.toUpperCase()}`)).toBe(false);
    expect(isTaskTypeJournalViewKey(`tasks.kanban.type.${UUID_2}`)).toBe(true);
    expect(isTaskTypeJournalViewKey('tasks.list')).toBe(false);
    expect(isTaskTypeJournalViewKey('tasks.list.type.not-a-uuid')).toBe(false);

    // Сохранение UI-полей карточек/таблицы в SavedView допустимо, а в CSV-экспорте — запрещено (#1925).
    expect(
      createSavedViewBodySchema.safeParse({
        name: 'Карточки переработок',
        entity: 'task',
        scope: { kind: 'journal', viewKey: taskJournalViewKey('kanban', UUID_1) },
        includeColumns: true,
        columns: [{ field: 'checklist' }, { field: 'spent' }, { field: `cf.${UUID_2}` }],
      }).success,
    ).toBe(true);
    expect(
      createListExportBodySchema.safeParse({
        entity: 'task',
        scope: { kind: 'type_default', typeId: UUID_1 },
        columns: [{ field: 'checklist' }],
      }).success,
    ).toBe(false);
    expect(
      createListExportBodySchema.safeParse({
        entity: 'task',
        scope: { kind: 'type_default', typeId: UUID_1 },
        columns: [{ field: 'title' }, { field: `cf.${UUID_2}` }],
      }).success,
    ).toBe(true);
    expect(systemBuiltinDefaultForViewKey('directory.employees')).toBe(BUILTIN_EMPLOYEE_ACTIVE_ID);
    expect(systemBuiltinDefaultForViewKey('letters.list')).toBeNull();
    expect(builtinFilterTreeById(BUILTIN_TASK_RECENT_14D_ID)).toBe(BUILTIN_TASK_RECENT_14D_TREE);
    expect(builtinFilterTreeById(BUILTIN_EMPLOYEE_ACTIVE_ID)).toBe(BUILTIN_EMPLOYEE_ACTIVE_TREE);
    expect(builtinFilterTreeById('unknown_preset')).toBeNull();
    expect(isValidBuiltinFilterId('letter', 'overdue')).toBe(true);
    expect(isValidBuiltinFilterId('folder', 'anything')).toBe(false);
  });
});

describe('filter-query.schemas и утилиты: граничные кейсы (#1319)', () => {
  it('валидирует все 5 видов ActorToken и извлекает их без дубликатов', () => {
    const tokens = [
      { kind: 'me' as const },
      { kind: 'user' as const, id: UUID_1 },
      { kind: 'department' as const, id: UUID_1, includeSubdepartments: false },
      { kind: 'department_head' as const, id: UUID_2 },
      { kind: 'role' as const, id: UUID_2 },
    ];
    for (const token of tokens) {
      expect(actorTokenSchema.safeParse(token).success).toBe(true);
      expect(isActorToken(token)).toBe(true);
    }
    expect(isActorToken({ kind: 'unknown' })).toBe(false);

    const tree = filterGroupSchema.parse({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'rule', field: 'assignee', op: 'eq', value: tokens[0] },
        { kind: 'rule', field: 'deadline', op: 'empty' },
        {
          kind: 'group',
          logic: 'or',
          items: [
            {
              kind: 'rule',
              field: 'creator',
              op: 'in',
              value: [tokens[1], tokens[2], tokens[3], tokens[4], tokens[1]],
            },
          ],
        },
      ],
    });
    expect(countFilterRules(tree)).toBe(3);
    expect(extractActorTokens([null, undefined, tree]).map(actorTokenKey)).toEqual([
      'me',
      `user:${UUID_1}`,
      `dept:${UUID_1}:0`,
      `head:${UUID_2}`,
      `role:${UUID_2}`,
    ]);
    expect(normalizeFilterTree(null)).toBeNull();
  });

  it('проверяет ошибки схем: relativeDateValueSchema, betweenValueSchema, filterRuleSchema, query/body', () => {
    expect(relativeDateValueSchema.safeParse({ preset: 'last_n_days' }).success).toBe(false);
    expect(relativeDateValueSchema.safeParse({ preset: 'last_n_days', days: 7 }).success).toBe(
      true,
    );
    expect(betweenValueSchema.safeParse({}).success).toBe(false);
    expect(betweenValueSchema.safeParse({ from: { amount: 10, currencyId: UUID_1 } }).success).toBe(
      true,
    );

    // Ошибки типов значений по операторам
    const badRule = (rule: Record<string, unknown>) =>
      filterGroupSchema.safeParse({ kind: 'group', logic: 'and', items: [rule] }).success;
    expect(badRule({ kind: 'rule', field: 'title', op: 'contains', value: '' })).toBe(false);
    expect(badRule({ kind: 'rule', field: 'number', op: 'gte', value: true })).toBe(false);
    expect(badRule({ kind: 'rule', field: 'stage', op: 'not_in', value: [] })).toBe(false);
    expect(badRule({ kind: 'rule', field: 'title', op: 'eq', value: [UUID_1] })).toBe(false);

    // Ошибки queryParam и bodySchema
    expect(filterTreeQueryParam.safeParse('{not-json').success).toBe(false);
    expect(filterTreeQueryParam.safeParse(JSON.stringify({ kind: 'group' })).success).toBe(false);
    expect(
      filterTreeQueryParam.safeParse(JSON.stringify(BUILTIN_TASK_RECENT_14D_TREE)).success,
    ).toBe(true);

    const hugeBodyTree = {
      kind: 'group',
      logic: 'and',
      items: Array.from({ length: FILTER_LIMITS.maxRules }, () => ({
        kind: 'rule',
        field: 'title',
        op: 'in',
        value: Array.from({ length: 30 }, () => 'Я'.repeat(30)),
      })),
    };
    expect(filterTreeBodySchema.safeParse(hugeBodyTree).success).toBe(false);
  });
});
