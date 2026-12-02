import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskStageWithCount } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { taskStagesOptions } from '../../../shared/api/task-stages.js';
import { tasksKeys } from '../../../shared/api/tasks-keys.js';
import { kanbanColumnKey } from '../../../shared/lib/board/kanban-column-key.js';
import { KANBAN_FEED_LIMIT } from '../../../shared/ui/board/kanban-feed-limit.js';
import {
  KANBAN_RECENT_CLOSED_DAYS,
  prefetchTasksBoard,
  tasksBoardFeedUrl,
  tasksBoardKey,
} from './tasks-board-prefetch.js';

vi.mock('../../../shared/api-client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/api-client.js')>()),
  api: vi.fn(),
}));

/**
 * Данные доски «Моих действий» — в кэш до клика (#438/#1051): под ТЕМИ ЖЕ
 * ключами, что читает доска, и той же глубины страницы — без снятого «Моего плана».
 */

const mockedApi = vi.mocked(api);

/** Демо-стадии с ненулевым количеством задач, чтобы колонки не скрылись при слиянии. */
const stages: TaskStageWithCount[] = [
  {
    id: 's1',
    name: 'В работе',
    order: 1,
    systemState: 'active',
    color: 'info',
    outcome: null,
    count: 2,
    overdueCount: 0,
    typeId: 't1',
    typeName: 'Стандартный',
  },
  {
    id: 's2',
    name: 'На утверждении',
    order: 2,
    systemState: 'done',
    color: 'warning',
    outcome: null,
    count: 1,
    overdueCount: 0,
    typeId: 't1',
    typeName: 'Стандартный',
  },
];

const stageFilter = {
  mode: 'my_actions' as const,
  recentClosedDays: KANBAN_RECENT_CLOSED_DAYS,
};

/** Ключ кэша первой страницы колонки доски «Моих действий». */
const columnKey = (stageId: string) =>
  kanbanColumnKey(tasksBoardKey({ mode: 'my_actions' }), stageId);
const urls = () => mockedApi.mock.calls.map(([url]) => String(url));

describe('предзагрузка канбана «Моих действий» (#438, #1051)', () => {
  afterEach(() => vi.clearAllMocks());

  it('каталог стадий и первая страница каждой колонки — под ключами доски, той же глубины', async () => {
    mockedApi.mockImplementation(async (url: string) => {
      if (url.startsWith('/tasks/stages')) return stages;
      return { items: [{ id: url }], nextCursor: null };
    });
    const client = new QueryClient();

    await prefetchTasksBoard(client);

    expect(client.getQueryData(taskStagesOptions(stageFilter).queryKey)).toEqual(stages);
    const s1Url = tasksBoardFeedUrl({
      stageIds: ['s1'],
      mode: 'my_actions',
      cursor: null,
      limit: KANBAN_FEED_LIMIT,
      recentClosedDays: KANBAN_RECENT_CLOSED_DAYS,
      includePrimaryAction: true,
    });
    const s2Url = tasksBoardFeedUrl({
      stageIds: ['s2'],
      mode: 'my_actions',
      cursor: null,
      limit: KANBAN_FEED_LIMIT,
      recentClosedDays: KANBAN_RECENT_CLOSED_DAYS,
      includePrimaryAction: true,
    });
    expect(client.getQueryData<{ items: { id: string }[] }>(columnKey('s1'))?.items[0]?.id).toBe(
      s1Url,
    );
    expect(client.getQueryData(columnKey('s2'))).toBeDefined();
    // Колонки грузятся после каталога стадий, с единым фильтром режима my_actions.
    expect(urls()).toEqual([
      `/tasks/stages?mode=my_actions&recentClosedDays=${KANBAN_RECENT_CLOSED_DAYS}`,
      s1Url,
      s2Url,
    ]);
  });

  it('свежие данные не перезапрашиваются: повторный прогрев ничего не стоит', async () => {
    mockedApi.mockImplementation(async (url: string) =>
      url.startsWith('/tasks/stages') ? stages : { items: [], nextCursor: null },
    );
    const client = new QueryClient();
    await prefetchTasksBoard(client);
    const first = urls().length;

    await prefetchTasksBoard(client);

    expect(urls().length).toBe(first);
  });

  it('отказ каталога стадий — без запросов колонок и без исключения', async () => {
    mockedApi.mockRejectedValue(new Error('500'));
    const client = new QueryClient();

    await expect(prefetchTasksBoard(client)).resolves.toBeUndefined();
    expect(urls().some((url) => url.includes('view=kanban'))).toBe(false);
  });

  it('ключ и адрес фида — те же, что собирает доска', () => {
    expect(tasksBoardKey({ mode: 'my_actions', search: '' })).toEqual(
      tasksKeys.kanban('board:my_actions'),
    );
    expect(
      tasksBoardKey({ mode: 'all_mine', role: 'assignee', typeId: 'type-1', search: ' отчёт ' }),
    ).toEqual(tasksKeys.kanban('board:all_mine|role:assignee|type:type-1', 'отчёт'));
    expect(
      tasksBoardFeedUrl({ stageIds: ['s1'], mode: 'my_actions', cursor: null, limit: 30 }),
    ).toBe('/tasks?view=kanban&mode=my_actions&limit=30&stageId=s1');
    expect(
      tasksBoardFeedUrl({
        stageIds: ['s1', 's2'],
        mode: 'all_mine',
        role: 'creator',
        cursor: 'c2',
        limit: 30,
        search: ' отчёт ',
        recentClosedDays: 14,
        includePrimaryAction: true,
      }),
    ).toBe(
      '/tasks?view=kanban&mode=all_mine&limit=30&stageIds=s1%2Cs2&role=creator&search=%D0%BE%D1%82%D1%87%D1%91%D1%82&cursor=c2&recentClosedDays=14&includePrimaryAction=true',
    );
  });
});
