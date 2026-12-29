import { describe, expect, it } from 'vitest';
import { BUILTIN_TASK_RECENT_14D_ID } from '@nodus/contracts';

import {
  hasNarrowingTaskFilters,
  isTasksFilterSearchInSync,
  parseTasksUrlState,
  serializeTasksFilterSearch,
} from './tasks-url-state.js';

const TYPE_ID = 'fffacc48-11db-441c-b465-2d9ce37effef';
const VIEW_ID = '11111111-1111-4111-8111-111111111111';

/** Unit-тесты URL-состояния журнала задач и классификации пустых состояний (#1970). */
describe('tasks-url-state (#1970)', () => {
  it('parseTasksUrlState валидирует type, role, q (≤128), f, preset, viewId и ft', () => {
    const parsed = parseTasksUrlState({
      type: TYPE_ID.toUpperCase(),
      mode: 'all',
      role: 'assignee',
      q: 'а'.repeat(150),
      f: JSON.stringify({ priority: 'high', scope: 'my_actions' }),
      viewId: VIEW_ID,
    });
    expect(parsed.typeId).toBe(TYPE_ID);
    expect(parsed.mode).toBe('all');
    expect(parsed.role).toBe('assignee');
    expect(parsed.query).toHaveLength(128);
    expect(parsed.hasFilterOverride).toBe(true);
    expect(parsed.filters).toEqual({ priority: 'high', scope: 'my_actions' });
    expect(parsed.activeViewId).toBe(VIEW_ID);
    expect(parsed.activeBuiltinId).toBeNull();
  });

  it('parseTasksUrlState отбрасывает битые UUID, неизвестные роли и повреждённый JSON', () => {
    const parsed = parseTasksUrlState({
      type: 'not-a-uuid',
      mode: 'unknown',
      role: 'superadmin',
      f: '{bad json',
      ft: '{"kind":"not-group"}',
    });
    expect(parsed.typeId).toBeUndefined();
    expect(parsed.mode).toBeUndefined();
    expect(parsed.role).toBeUndefined();
    expect(parsed.hasFilterOverride).toBe(false);
    expect(parsed.filters).toEqual({});
    expect(parsed.advancedTree).toBeNull();
  });

  it('f=clear восстанавливает явный сброс фильтров без возврата дефолтной скрепки', () => {
    const parsed = parseTasksUrlState({ f: 'clear' });
    expect(parsed.hasFilterOverride).toBe(true);
    expect(parsed.filters).toEqual({});
  });

  it('serializeTasksFilterSearch оставляет URL чистым без ручных правок и пишет f=clear при сбросе', () => {
    const untouched = serializeTasksFilterSearch({
      query: '',
      filters: { closedSlice: '14' },
      activeBuiltinId: BUILTIN_TASK_RECENT_14D_ID,
      activeViewId: null,
      advancedTree: null,
      isUserTouched: false,
    });
    expect(untouched).toEqual({
      q: undefined,
      f: undefined,
      preset: undefined,
      viewId: undefined,
      ft: undefined,
    });

    const cleared = serializeTasksFilterSearch({
      query: 'Смета',
      filters: {},
      activeBuiltinId: null,
      activeViewId: null,
      advancedTree: null,
      isUserTouched: true,
    });
    expect(cleared).toEqual({
      q: 'Смета',
      f: 'clear',
      preset: undefined,
      viewId: undefined,
      ft: undefined,
    });
    expect(isTasksFilterSearchInSync({ q: 'Смета', f: 'clear' }, cleared)).toBe(true);
    expect(isTasksFilterSearchInSync({ q: 'Другое', f: 'clear' }, cleared)).toBe(false);
  });

  it('поддерживает значения, распарсенные defaultParseSearch (числовой q, объектные f и ft) (#1970)', () => {
    const validTree = {
      kind: 'group',
      logic: 'and',
      items: [{ kind: 'rule', field: 'priority', op: 'eq', value: 'high' }],
    };
    const parsed = parseTasksUrlState({
      q: 42,
      f: { priority: 'high', deadline: { from: '2026-12-01', to: '2026-12-31' } },
      ft: validTree,
    });
    expect(parsed.query).toBe('42');
    expect(parsed.filters).toEqual({
      priority: 'high',
      deadline: { from: '2026-12-01', to: '2026-12-31' },
    });
    expect(parsed.advancedTree).toEqual(validTree);

    // isTasksFilterSearchInSync считает числовой q и объектные f/ft синхронизированными без цикла navigate.
    expect(
      isTasksFilterSearchInSync(
        { q: 42, f: { priority: 'high' } },
        {
          q: '42',
          f: JSON.stringify({ priority: 'high' }),
          preset: undefined,
          viewId: undefined,
          ft: undefined,
        },
      ),
    ).toBe(true);
    expect(
      isTasksFilterSearchInSync(
        { q: 42, ft: validTree },
        {
          q: '42',
          f: undefined,
          preset: undefined,
          viewId: undefined,
          ft: JSON.stringify(validTree),
        },
      ),
    ).toBe(true);
  });

  it('отклоняет невалидный ft по filterGroupSchema, опасные ключи и битые labels в f, а также превышение лимита байт (#1970)', () => {
    // Битое дерево с неизвестным оператором и лишними полями отклоняется filterGroupSchema.
    const badTree = parseTasksUrlState({
      ft: JSON.stringify({
        kind: 'group',
        logic: 'and',
        items: [{ kind: 'rule', field: 'title', op: 'sql_inject', value: 'x' }],
      }),
    });
    expect(badTree.advancedTree).toBeNull();
    expect(badTree.hasFilterOverride).toBe(false);

    // Попытка prototype pollution и нестроковых labels в f отбрасывается.
    const malicious = parseTasksUrlState({
      f: '{"__proto__":{"polluted":"yes"},"constructor":"bad","prototype":"bad","assignee":{"__cond":true,"op":"eq","value":"u1","labels":{"u1":{"nested":1}}},"priority":"urgent"}',
    });
    expect(Object.prototype).not.toHaveProperty('polluted');
    expect(Object.keys(malicious.filters)).toEqual(['priority']);
    expect(malicious.filters).toEqual({ priority: 'urgent' });

    // Если в f были только опасные/невалидные ключи — это не считается явным сбросом фильтров.
    const onlyBad = parseTasksUrlState({
      f: '{"__proto__":"x","constructor":"y"}',
    });
    expect(onlyBad.hasFilterOverride).toBe(false);
    expect(onlyBad.filters).toEqual({});

    // Превышение MAX_URL_JSON_BYTES для объектного f безопасно игнорируется.
    const oversized = parseTasksUrlState({
      f: { note: 'x'.repeat(5000) },
    });
    expect(oversized.hasFilterOverride).toBe(false);
    expect(oversized.filters).toEqual({});
  });

  it('hasNarrowingTaskFilters отделяет онбординг и «Мои действия» от сужающих фильтров/поиска/роли', () => {
    const base = {
      search: '',
      typeId: undefined,
      role: undefined,
      mode: 'all_mine' as const,
      filters: { closedSlice: '14' },
      hasComplexTree: false,
      activeViewId: null,
      activeBuiltinId: BUILTIN_TASK_RECENT_14D_ID,
    };
    // Чистый дефолтный экран — онбординг, а не «Ничего не найдено».
    expect(hasNarrowingTaskFilters(base)).toBe(false);
    // Очередь «Требует действия» без доп. фильтров — родной экран «Всё разобрано».
    expect(
      hasNarrowingTaskFilters({
        ...base,
        mode: 'my_actions',
        filters: { scope: 'my_actions' },
        activeBuiltinId: 'my-actions',
      }),
    ).toBe(false);
    // Очередь «Требует внимания» (непрочитанные) — активное сужение выборки (#2028).
    expect(hasNarrowingTaskFilters({ ...base, mode: 'my_unread' })).toBe(true);
    // Поиск, роль, тип, просрочено или любой фильтр — «Ничего не найдено» + кнопка сброса.
    expect(hasNarrowingTaskFilters({ ...base, search: 'Смета' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, role: 'observer' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, typeId: TYPE_ID })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, mode: 'my_overdue' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, filters: { priority: 'urgent' } })).toBe(true);
  });
});
