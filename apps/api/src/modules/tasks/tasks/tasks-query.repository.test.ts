import { describe, expect, it, vi } from 'vitest';

import { TasksQueryRepository } from './tasks-query.repository.js';

describe('TasksQueryRepository.findIdsBySearch — защита INT4 (#1510)', () => {
  it('не подставляет числа > INT4 (2147483647) в числовой фильтр Task.number', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repo = new TasksQueryRepository({ task: { findMany } } as never);
    await repo.findIdsBySearch('12345678901', 20);
    const where = findMany.mock.calls[0]![0].where as { OR: Array<Record<string, unknown>> };
    expect(where.OR.some((c) => 'number' in c)).toBe(false);
  });

  it('подставляет валидный номер задачи в пределах INT4', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const repo = new TasksQueryRepository({ task: { findMany } } as never);
    await repo.findIdsBySearch('ПП-42', 20);
    const where = findMany.mock.calls[0]![0].where as { OR: Array<Record<string, unknown>> };
    expect(where.OR).toContainEqual({ number: 42 });
  });

  it('делегирует feedFilters с hiddenProjectIds и фильтрует видимые parentId в visibleTaskIds', async () => {
    const findMany = vi.fn().mockResolvedValue([{ id: 't-vis' }]);
    const repo = new TasksQueryRepository({ task: { findMany } } as never);

    const filters = repo.feedFilters(
      { limit: 20, projectId: 'p-secret' } as never,
      'u-1',
      new Date('2026-12-23T12:00:00.000Z'),
      ['p-secret'],
    );
    expect(filters).toContainEqual({ id: { in: [] } });

    expect(await repo.visibleTaskIds([], {})).toEqual(new Set());
    expect(findMany).not.toHaveBeenCalled();

    const visible = await repo.visibleTaskIds(['t-vis', 't-vis', 't-hidden'], { deletedAt: null });
    expect(visible).toEqual(new Set(['t-vis']));
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
