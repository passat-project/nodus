import type { ListTasksQuery } from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { buildTaskFeedFilters } from './task-feed-filters.js';

/** Создаёт базовый запрос списка задач для проверки фильтров фида. */
function makeQuery(overrides: Partial<ListTasksQuery> = {}): ListTasksQuery {
  return {
    limit: 50,
    ...overrides,
  } as ListTasksQuery;
}

/** Unit-тесты `buildTaskFeedFilters` — фильтры фида и защита от оракула закрытых проектов (#1794). */
describe('buildTaskFeedFilters', () => {
  const now = new Date('2026-12-23T12:00:00.000Z');

  it('собирает базовые фильтры ролей, стадий, срока, родителя, типа, просрочки и поиска', () => {
    const assigneeFilters = buildTaskFeedFilters(
      makeQuery({
        role: 'assignee',
        stageId: 'st-1',
        stageIds: ['st-1', 'st-2'],
        recentClosedDays: 7,
        assigneeId: 'u-2',
        parentId: 't-parent',
        typeId: 'type-1',
        overdue: true,
        search: 'ПП-42',
      }),
      'u-1',
      now,
    );

    expect(assigneeFilters).toEqual(
      expect.arrayContaining([
        { assigneeId: 'u-1' },
        { stageId: 'st-1' },
        { stageId: { in: ['st-1', 'st-2'] } },
        { assigneeId: 'u-2' },
        { parentId: 't-parent' },
        { typeId: 'type-1' },
      ]),
    );
    expect(
      assigneeFilters.some((clause) => Array.isArray(clause.OR) && clause.OR.length === 2),
    ).toBe(true);

    expect(buildTaskFeedFilters(makeQuery({ role: 'creator' }), 'u-1', now)).toContainEqual({
      creatorId: 'u-1',
    });
    expect(buildTaskFeedFilters(makeQuery({ role: 'coexecutor' }), 'u-1', now)).toContainEqual({
      participants: { some: { userId: 'u-1', role: 'coexecutor' } },
    });
    expect(buildTaskFeedFilters(makeQuery({ role: 'observer' }), 'u-1', now)).toContainEqual({
      participants: { some: { userId: 'u-1', role: 'observer' } },
    });
  });

  it('отсекает фильтр по скрытому закрытому проекту и исключает его задачи при фильтре по папке', () => {
    const hidden = ['p-secret'];

    const byHiddenProject = buildTaskFeedFilters(
      makeQuery({ projectId: 'p-secret' }),
      'u-1',
      now,
      hidden,
    );
    expect(byHiddenProject).toContainEqual({ id: { in: [] } });

    const byVisibleProject = buildTaskFeedFilters(
      makeQuery({ projectId: 'p-open' }),
      'u-1',
      now,
      hidden,
    );
    expect(byVisibleProject).toContainEqual({ projectId: 'p-open' });

    const byNodeWithHidden = buildTaskFeedFilters(makeQuery({ nodeId: 'n-1' }), 'u-1', now, hidden);
    expect(byNodeWithHidden).toContainEqual({
      AND: [
        { nodeId: 'n-1' },
        { OR: [{ projectId: null }, { projectId: { notIn: ['p-secret'] } }] },
      ],
    });

    const byNodeWithoutHidden = buildTaskFeedFilters(makeQuery({ nodeId: 'n-1' }), 'u-1', now);
    expect(byNodeWithoutHidden).toContainEqual({ nodeId: 'n-1' });
  });

  it('не добавляет числовой фильтр для нечислового поиска или числа сверх INT4 и сохраняет букву ё', () => {
    const filters = buildTaskFeedFilters(makeQuery({ search: '99999999999' }), 'u-1', now);
    expect(filters).toEqual([{ title: { contains: '99999999999', mode: 'insensitive' } }]);

    const yoFilters = buildTaskFeedFilters(makeQuery({ search: 'Расчёт Семёнова' }), 'u-1', now);
    expect(yoFilters).toEqual([
      {
        AND: [
          { title: { contains: 'Расчёт', mode: 'insensitive' } },
          { title: { contains: 'Семёнова', mode: 'insensitive' } },
        ],
      },
    ]);
  });
});
