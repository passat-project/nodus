import { describe, expect, it } from 'vitest';

import {
  BUILTIN_TASK_RECENT_14D_ID,
  BUILTIN_TASK_RECENT_14D_TREE,
  FILTER_LIMITS,
  actorTokenKey,
  applyCompanyFilterDefaultsBodySchema,
  effectiveFilterTree,
  extractActorTokens,
  filterGroupSchema,
  filterTreeQueryParam,
  hasListExt,
  isValidBuiltinFilterId,
  legacyPredicatesToFilterTree,
  normalizeFilterTree,
  resolveRelativeDateRange,
  updateUserFilterPrefsBodySchema,
  utf8ByteLength,
} from '../index.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';

describe('filter-query.schemas (#1319)', () => {
  it('валидирует 2-уровневое дерево И/ИЛИ и отвергает глубину > 2 без рекурсии', () => {
    expect(filterGroupSchema.safeParse(BUILTIN_TASK_RECENT_14D_TREE).success).toBe(true);

    // Глубина 3: вложенная группа внутри вложенной группы запрещена.
    const depth3 = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'group',
          logic: 'or',
          items: [
            {
              kind: 'group',
              logic: 'and',
              items: [{ kind: 'rule', field: 'title', op: 'contains', value: 'x' }],
            },
          ],
        },
      ],
    };
    expect(filterGroupSchema.safeParse(depth3).success).toBe(false);
  });

  it('отвергает > 20 правил всего по дереву и > 50 значений в операторе in', () => {
    const tooManyRules = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'group',
          logic: 'or',
          items: Array.from({ length: 11 }, (_, i) => ({
            kind: 'rule',
            field: 'title',
            op: 'contains',
            value: `a${i}`,
          })),
        },
        {
          kind: 'group',
          logic: 'or',
          items: Array.from({ length: 10 }, (_, i) => ({
            kind: 'rule',
            field: 'title',
            op: 'contains',
            value: `b${i}`,
          })),
        },
      ],
    };
    expect(filterGroupSchema.safeParse(tooManyRules).success).toBe(false);

    const tooManyValues = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'rule',
          field: 'stage',
          op: 'in',
          value: Array.from({ length: FILTER_LIMITS.maxValuesPerRule + 1 }, (_, i) => `v${i}`),
        },
      ],
    };
    expect(filterGroupSchema.safeParse(tooManyValues).success).toBe(false);
  });

  it('проверяет лимит UTF-8 байт (кириллица) для filterTreeQueryParam', () => {
    // 190 кириллических символов ~ 380 байт, а 20 таких правил > 4096 байт UTF-8.
    const bigTree = {
      kind: 'group',
      logic: 'and',
      items: Array.from({ length: 12 }, () => ({
        kind: 'rule',
        field: 'title',
        op: 'contains',
        value: 'Я'.repeat(180),
      })),
    };
    const raw = JSON.stringify(bigTree);
    expect(raw.length).toBeLessThan(FILTER_LIMITS.maxQueryBytes);
    expect(utf8ByteLength(raw)).toBeGreaterThan(FILTER_LIMITS.maxQueryBytes);
    expect(filterTreeQueryParam.safeParse(raw).success).toBe(false);
  });

  it('валидирует строгость операторов: empty без value, between с общей валютой, date_relative', () => {
    const badEmpty = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'deadline', op: 'empty', value: 'x' }],
    };
    expect(filterGroupSchema.safeParse(badEmpty).success).toBe(false);

    const badMoneyBetween = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'rule',
          field: `cf.${U1}`,
          op: 'between',
          value: {
            from: { amount: 10, currencyId: U1 },
            to: { amount: 20, currencyId: U2 },
          },
        },
      ],
    };
    expect(filterGroupSchema.safeParse(badMoneyBetween).success).toBe(false);

    const badRelative = {
      kind: 'group',
      logic: 'and',
      items: [
        {
          kind: 'rule',
          field: 'deadline',
          op: 'date_relative',
          value: { preset: 'today', days: 5 },
        },
      ],
    };
    expect(filterGroupSchema.safeParse(badRelative).success).toBe(false);
  });

  it('нормализует пустые группы и извлекает уникальные ActorToken', () => {
    const withEmpty = filterGroupSchema.parse({
      kind: 'group',
      logic: 'and',
      items: [
        { kind: 'group', logic: 'or', items: [] },
        {
          kind: 'rule',
          field: 'assignee',
          op: 'in',
          value: [
            { kind: 'me' },
            { kind: 'department', id: U1, includeSubdepartments: true },
            { kind: 'me' },
          ],
        },
      ],
    });
    const norm = normalizeFilterTree(withEmpty);
    expect(norm?.items).toHaveLength(1);
    expect(
      normalizeFilterTree({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'group', logic: 'or', items: [] }],
      }),
    ).toBeNull();

    const tokens = extractActorTokens(norm);
    expect(tokens.map(actorTokenKey)).toEqual(['me', `dept:${U1}:1`]);
  });
});

describe('relative-date (#1319)', () => {
  it('считает полуночи в Europe/Minsk (00:30 Minsk = 21:30 UTC вчера)', () => {
    // 2026-12-15 00:30 Minsk = 2026-12-14T21:30:00Z.
    const now = new Date('2026-12-14T21:30:00.000Z');
    const today = resolveRelativeDateRange({ preset: 'today' }, now, 'Europe/Minsk');
    expect(today.fromDay).toBe('2026-12-15');
    expect(today.toDay).toBe('2026-12-15');
    expect(today.fromUtc.toISOString()).toBe('2026-12-14T21:00:00.000Z');
    expect(today.toUtc.toISOString()).toBe('2026-12-15T21:00:00.000Z');

    const last14 = resolveRelativeDateRange(
      { preset: 'last_n_days', days: 14 },
      now,
      'Europe/Minsk',
    );
    expect(last14.fromDay).toBe('2026-12-02');
    expect(last14.toDay).toBe('2026-12-15');

    // Неделя Пн-Вс (2026-12-15 — вторник → Пн 2026-12-14 .. Вс 2026-12-20).
    const week = resolveRelativeDateRange({ preset: 'this_week' }, now, 'Europe/Minsk');
    expect(week.fromDay).toBe('2026-12-14');
    expect(week.toDay).toBe('2026-12-20');
  });
});

describe('filter-compat & workspace schemas (#1319)', () => {
  it('конвертирует легаси предикаты (включая outcome, result_issued и folder.kind)', () => {
    const folderTree = legacyPredicatesToFilterTree([{ kind: 'type_is', typeId: U1 }], 'folder');
    expect(folderTree.items[0]).toMatchObject({ field: 'kind', op: 'eq', value: U1 });

    const taskTree = effectiveFilterTree({
      entity: 'task',
      filter: [{ kind: 'outcome', outcome: 'success' }, { kind: 'result_issued' }],
      filterTree: undefined,
    });
    expect(taskTree.items).toHaveLength(2);
    expect(isValidBuiltinFilterId('task', BUILTIN_TASK_RECENT_14D_ID)).toBe(true);
    expect(isValidBuiltinFilterId('project', BUILTIN_TASK_RECENT_14D_ID)).toBe(false);
    expect(hasListExt({ viewId: U1 })).toBe(true);
    expect(hasListExt({ filterTree: BUILTIN_TASK_RECENT_14D_TREE })).toBe(true);
  });

  it('updateUserFilterPrefsBodySchema без дефолтов; applyCompanyFilterDefaultsBodySchema требует флаг', () => {
    expect(updateUserFilterPrefsBodySchema.parse({ entity: 'task' })).toEqual({ entity: 'task' });
    expect(
      applyCompanyFilterDefaultsBodySchema.safeParse({
        viewKey: 'tasks.list',
        entity: 'task',
        applyDefaultFilter: false,
        applyVisibleFields: false,
      }).success,
    ).toBe(false);
  });
});
