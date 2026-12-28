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
      role: 'assignee',
      q: 'а'.repeat(150),
      f: JSON.stringify({ priority: 'high', scope: 'my_actions' }),
      viewId: VIEW_ID,
    });
    expect(parsed.typeId).toBe(TYPE_ID);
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
      role: 'superadmin',
      f: '{bad json',
      ft: '{"kind":"not-group"}',
    });
    expect(parsed.typeId).toBeUndefined();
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
        activeBuiltinId: 'attention',
      }),
    ).toBe(false);
    // Поиск, роль, тип, просрочено или любой фильтр — «Ничего не найдено» + кнопка сброса.
    expect(hasNarrowingTaskFilters({ ...base, search: 'Смета' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, role: 'observer' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, typeId: TYPE_ID })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, mode: 'my_overdue' })).toBe(true);
    expect(hasNarrowingTaskFilters({ ...base, filters: { priority: 'urgent' } })).toBe(true);
  });
});
