import { describe, expect, it, vi } from 'vitest';

import { TasksQueryRepository } from './tasks-query.repository.js';

describe('TasksQueryRepository.findIdsBySearch — защита INT4 и умный SQL (#1510, #1964)', () => {
  it('не подставляет числа > INT4 (2147483647) в числовой фильтр Task.number', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([]);
    const repo = new TasksQueryRepository({ $queryRaw } as never);
    await repo.findIdsBySearch('12345678901', 20);
    const sqlArg = $queryRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(sqlArg.sql).not.toContain('number =');
  });

  it('подставляет валидный номер задачи в пределах INT4 и умный SQL (ё↔е, без дефисов)', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([{ id: 't-42' }]);
    const repo = new TasksQueryRepository({ $queryRaw } as never);
    await expect(repo.findIdsBySearch('ПП-42', 20)).resolves.toEqual(['t-42']);
    const sqlArg = $queryRaw.mock.calls[0]![0] as { sql: string; values: unknown[] };
    expect(sqlArg.sql).toContain('number =');
    expect(sqlArg.sql).toContain("replace(lower(COALESCE(title, '')), 'ё', 'е') LIKE");
    expect(sqlArg.values).toContain(42);
    expect(sqlArg.values).toContain('%пп42%');
    expect(sqlArg.values).toContain(20);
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
