import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, ListTasksQuery } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { TasksQueryService } from './tasks-query.service.js';

const USER: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
};

const TASK_1 = { id: '22222222-2222-4222-8222-222222222222', number: 10 };

/** Создаёт `TasksQueryService` с моками зависимостей для тестов `list` (#1807). */
function makeService() {
  const reads = {
    feedFilters: vi.fn((q: ListTasksQuery) => (q.search ? [{ title: q.search }] : [])),
    list: vi.fn().mockResolvedValue({ rows: [], sortKeys: new Map() }),
  };
  const viewers = {
    resolve: vi.fn().mockResolvedValue({
      id: USER.id,
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
      deciderTaskIds: [],
    }),
  };
  const mapper = {
    toListItems: vi.fn(async (rows: { id: string }[]) =>
      rows.map((r) => ({ id: r.id, customFields: {} })),
    ),
  };
  const customFields = { refsMany: vi.fn().mockResolvedValue([]) };
  const formulas = { stateFor: vi.fn().mockResolvedValue(new Map()) };

  const service = new TasksQueryService(
    {} as never,
    reads as never,
    {} as never,
    viewers as never,
    mapper as never,
    {} as never,
    {} as never,
    customFields as never,
    {} as never,
    formulas as never,
    {} as never,
    {} as never,
  );
  return { service, reads };
}

describe('TasksQueryService.list — fallback раскладки (#1807)', () => {
  it('при пустой выдаче по q.search переключается на альтернативную раскладку', async () => {
    const { service, reads } = makeService();
    reads.list
      .mockResolvedValueOnce({ rows: [], sortKeys: new Map() })
      .mockResolvedValueOnce({ rows: [TASK_1], sortKeys: new Map() });

    const res = await service.list(USER, {
      scope: 'mine',
      view: 'list',
      limit: 20,
      search: 'ghbdtn',
    });

    expect(res.items).toEqual([expect.objectContaining({ id: TASK_1.id })]);
    expect(reads.feedFilters).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ search: 'ghbdtn' }),
      USER.id,
      expect.any(Date),
      [],
    );
    expect(reads.feedFilters).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ search: 'привет' }),
      USER.id,
      expect.any(Date),
      [],
    );
    expect(reads.list).toHaveBeenCalledTimes(2);
  });

  it('при непустой выдаче делает ровно один вызов без повтора', async () => {
    const { service, reads } = makeService();
    reads.list.mockResolvedValueOnce({ rows: [TASK_1], sortKeys: new Map() });

    const res = await service.list(USER, {
      scope: 'mine',
      view: 'list',
      limit: 20,
      search: 'привет',
    });

    expect(res.items).toEqual([expect.objectContaining({ id: TASK_1.id })]);
    expect(reads.list).toHaveBeenCalledTimes(1);
  });

  it('на 2-й странице (cursor) проверяет probe(limit: 1, cursor: undefined) и догружает fallback только при 0 по оригиналу', async () => {
    const { service, reads } = makeService();
    const cursor = encodeCursor({ n: 20 });

    // Случай 1: по оригиналу запись в базе есть (конец списка) → fallback не вызывается.
    reads.list
      .mockResolvedValueOnce({ rows: [], sortKeys: new Map() })
      .mockResolvedValueOnce({ rows: [TASK_1], sortKeys: new Map() });
    const endOfOriginal = await service.list(USER, {
      scope: 'mine',
      view: 'list',
      limit: 20,
      cursor,
      search: 'ghbdtn',
    });
    expect(endOfOriginal.items).toEqual([]);
    expect(reads.list).toHaveBeenCalledTimes(2);
    expect(reads.list).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      { kind: 'number', after: undefined },
      1,
      USER.id,
    );

    // Случай 2: по оригиналу в базе 0 → догружает 2-ю страницу по переключённой раскладке.
    reads.list.mockReset();
    reads.list
      .mockResolvedValueOnce({ rows: [], sortKeys: new Map() })
      .mockResolvedValueOnce({ rows: [], sortKeys: new Map() })
      .mockResolvedValueOnce({ rows: [TASK_1], sortKeys: new Map() });
    const fallbackNext = await service.list(USER, {
      scope: 'mine',
      view: 'list',
      limit: 20,
      cursor,
      search: 'ghbdtn',
    });
    expect(fallbackNext.items).toEqual([expect.objectContaining({ id: TASK_1.id })]);
    expect(reads.list).toHaveBeenCalledTimes(3);
  });

  it('фильтр hasSubtasks добавляет children.some / children.none по visibleTasksWhere (#1855)', async () => {
    const { service, reads } = makeService();
    await service.list(USER, { scope: 'mine', view: 'list', limit: 20, hasSubtasks: true });
    await service.list(USER, { scope: 'mine', view: 'list', limit: 20, hasSubtasks: false });

    const whereTrue = reads.list.mock.calls[0]?.[0] as { AND?: Record<string, unknown>[] };
    const whereFalse = reads.list.mock.calls[1]?.[0] as { AND?: Record<string, unknown>[] };
    expect(whereTrue.AND).toEqual(
      expect.arrayContaining([expect.objectContaining({ children: { some: expect.any(Object) } })]),
    );
    expect(whereFalse.AND).toEqual(
      expect.arrayContaining([expect.objectContaining({ children: { none: expect.any(Object) } })]),
    );
  });
});
