import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

import { projectsKeys } from './projects-list.js';
import {
  invalidateAfterTaskMutation,
  invalidateAllTasksNow,
  invalidateKanbanColumnsHolding,
  invalidateNow,
  invalidateParentTaskGates,
  resetRecentInvalidations,
  wasInvalidatedRecently,
} from './task-invalidate.js';
import { tasksKeys } from './tasks-keys.js';

type Invalidate = QueryClient['invalidateQueries'];
type Filters = NonNullable<Parameters<Invalidate>[0]>;

afterEach(() => {
  resetRecentInvalidations(); // метки — память модуля, не кэш
  vi.useRealTimers();
});

describe('invalidateAllTasksNow (#1051): массовая правка — один раунд', () => {
  it('перезапрашивает всё и ставит метку на каждый ключ задач в кэше; чужие модули не задевает', () => {
    const client = new QueryClient();
    const pages = tasksKeys.listPages();
    const board = tasksKeys.kanban('personal');
    client.setQueryData(pages, {});
    client.setQueryData(tasksKeys.detail('t1'), {});
    client.setQueryData(board, {});
    client.setQueryData(projectsKeys.detail('p1'), {});
    const spy = vi.spyOn(client, 'invalidateQueries');

    invalidateAllTasksNow(client);

    // Один вызов префиксом — эхо собственных событий найдёт метку на каждом ключе.
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: tasksKeys.all });
    expect(wasInvalidatedRecently(pages)).toBe(true);
    expect(wasInvalidatedRecently(tasksKeys.detail('t1'))).toBe(true);
    expect(wasInvalidatedRecently(board)).toBe(true);
    expect(wasInvalidatedRecently(projectsKeys.detail('p1'))).toBe(false);
  });
});

describe('invalidateAfterTaskMutation (#1051): одна правка — один раунд', () => {
  const collected = (spy: MockInstance<Invalidate>): Filters[] =>
    spy.mock.calls.map(([filters]) => (filters ?? {}) as Filters);

  it('деталь, переходы, действия и счётчики перезапрашиваются сразу; доски, журнал и ветки — только помечаются', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    invalidateAfterTaskMutation(client, 't1');
    const calls = collected(spy);
    const keys = calls.map((f) => f.queryKey);
    expect(keys).toContainEqual(tasksKeys.detail('t1'));
    expect(keys).toContainEqual(tasksKeys.transitions('t1'));
    expect(keys).toContainEqual(tasksKeys.actions('t1'));
    expect(keys).toContainEqual(tasksKeys.counters());
    const staleOnly = (key: readonly unknown[]) =>
      calls.some(
        (f) => JSON.stringify(f.queryKey) === JSON.stringify(key) && f.refetchType === 'none',
      );
    expect(staleOnly(tasksKeys.kanbanAll())).toBe(true);
    expect(staleOnly(tasksKeys.listPages())).toBe(true);
    expect(staleOnly(tasksKeys.branchAll())).toBe(true);
    // Сразу перезапрашиваются только точечные ключи карточки и счётчик рейки (без широких досок/журналов).
    const immediateKeys = calls
      .filter((f) => f.refetchType !== 'none')
      .map((f) => JSON.stringify(f.queryKey));
    expect(immediateKeys).toEqual([
      JSON.stringify(tasksKeys.detail('t1')),
      JSON.stringify(tasksKeys.transitions('t1')),
      JSON.stringify(tasksKeys.actions('t1')),
      JSON.stringify(tasksKeys.history('t1')),
      JSON.stringify(tasksKeys.counters()),
    ]);
    // Каталоги стадий и агрегаты узлов правка имени не трогает.
    expect(keys).not.toContainEqual(tasksKeys.stages());
    expect(keys).not.toContainEqual(projectsKeys.structures());
  });

  it('срок обновляет каталоги стадий («просрочено»); плановое время и атрибуты — агрегаты узлов (#467)', () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, 'invalidateQueries');
    invalidateAfterTaskMutation(client, 't1', {
      deadline: true,
      plannedMinutes: true,
      structure: true,
    });
    const keys = collected(spy).map((f) => f.queryKey);
    expect(keys).toContainEqual(tasksKeys.stages());
    expect(keys).toContainEqual(tasksKeys.counters());
    expect(keys).toContainEqual(projectsKeys.structures());
  });

  it('перезапрос своей мутации ставит метку: эхо того же ключа в окне TTL пропускается, позже — проходит', () => {
    vi.useFakeTimers();
    const start = 1_000_000;
    vi.setSystemTime(start);
    const client = new QueryClient();
    vi.spyOn(client, 'invalidateQueries');
    void invalidateNow(client, tasksKeys.detail('t1'));
    expect(wasInvalidatedRecently(tasksKeys.detail('t1'))).toBe(true);
    expect(wasInvalidatedRecently(tasksKeys.detail('t2'))).toBe(false);
    vi.setSystemTime(start + 1_999);
    expect(wasInvalidatedRecently(tasksKeys.detail('t1'))).toBe(true);
    vi.setSystemTime(start + 2_000);
    expect(wasInvalidatedRecently(tasksKeys.detail('t1'))).toBe(false);
  });

  it('invalidateParentTaskGates и invalidateKanbanColumnsHolding сразу обновляют родителя и колонку канбана (#1441)', () => {
    const client = new QueryClient();
    const colWork = [...tasksKeys.kanban('global'), 'column', 'st-work'] as const;
    const colDone = [...tasksKeys.kanban('global'), 'column', 'st-done'] as const;
    client.setQueryData(colWork, { items: [{ id: 'parent-1' }], nextCursor: null });
    client.setQueryData(colDone, { items: [{ id: 'other-1' }], nextCursor: null });
    const spy = vi.spyOn(client, 'invalidateQueries');

    invalidateParentTaskGates(client, 'parent-1');
    const keys = collected(spy)
      .filter((f) => f.refetchType !== 'none')
      .map((f) => JSON.stringify(f.queryKey));

    expect(keys).toContain(JSON.stringify(tasksKeys.detail('parent-1')));
    expect(keys).toContain(JSON.stringify(tasksKeys.branchAll()));
    expect(keys).toContain(JSON.stringify(tasksKeys.transitions('parent-1')));
    expect(keys).toContain(JSON.stringify(tasksKeys.actions('parent-1')));
    expect(keys).toContain(JSON.stringify(colWork));
    expect(keys).not.toContain(JSON.stringify(colDone));

    spy.mockClear();
    const colReview = [...tasksKeys.kanban('global'), 'column', 'system:done'] as const;
    client.setQueryData(colReview, { items: [], nextCursor: null });
    invalidateKanbanColumnsHolding(client, ['other-1'], { id: 'st-review', systemState: 'done' });
    expect(collected(spy).map((f) => JSON.stringify(f.queryKey))).toEqual([
      JSON.stringify(colDone),
      JSON.stringify(colReview),
    ]);
  });

  it('правка срока сразу обновляет колонки кэшированной доски board:my_overdue (#1511)', () => {
    const client = new QueryClient();
    const overdueWork = [
      ...tasksKeys.kanban('board:my_overdue'),
      'column',
      'system:active',
    ] as const;
    const overdueTypeWork = [
      ...tasksKeys.kanban('board:my_overdue|type:t-1'),
      'column',
      'st-1',
    ] as const;
    const regularWork = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:active'] as const;
    client.setQueryData(overdueWork, { items: [], nextCursor: null });
    client.setQueryData(overdueTypeWork, { items: [], nextCursor: null });
    client.setQueryData(regularWork, { items: [], nextCursor: null });
    const spy = vi.spyOn(client, 'invalidateQueries');

    invalidateAfterTaskMutation(client, 'new-overdue-task', { deadline: true });

    const immediateKeys = collected(spy)
      .filter((f) => f.refetchType !== 'none')
      .map((f) => JSON.stringify(f.queryKey));
    expect(immediateKeys).toContain(JSON.stringify(overdueWork));
    expect(immediateKeys).toContain(JSON.stringify(overdueTypeWork));
    expect(immediateKeys).not.toContain(JSON.stringify(regularWork));
    expect(wasInvalidatedRecently(overdueWork)).toBe(true);
    expect(wasInvalidatedRecently(overdueTypeWork)).toBe(true);
  });

  it('invalidateKanbanColumnsHolding обновляет колонку с подзадачей при изменении её offscreen-родителя (#1901)', () => {
    const client = new QueryClient();
    const colSubtask = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:active'] as const;
    const colUnrelated = [...tasksKeys.kanban('board:all_mine'), 'column', 'system:done'] as const;
    client.setQueryData(colSubtask, {
      items: [{ id: 'child-1', parentId: 'parent-offscreen' }],
      nextCursor: null,
    });
    client.setQueryData(colUnrelated, {
      items: [{ id: 'other-1', parentId: null }],
      nextCursor: null,
    });
    const spy = vi.spyOn(client, 'invalidateQueries');

    invalidateKanbanColumnsHolding(client, ['parent-offscreen']);

    const keys = collected(spy).map((f) => JSON.stringify(f.queryKey));
    expect(keys).toContain(JSON.stringify(colSubtask));
    expect(keys).not.toContain(JSON.stringify(colUnrelated));
  });
});
