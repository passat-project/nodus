import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { TASK_EVENTS, type Paginated, type TaskListItem } from '@nodus/contracts';

import { tasksKeys } from '../api/tasks-keys.js';
import { kanbanColumnKey } from '../lib/board/kanban-column-key.js';
import type { EchoAwareBatcher, PushOptions } from './echo-batcher.js';
import type { InvalidationTier } from './invalidation-batcher.js';
import { pushTaskKeys } from './task-invalidation.js';

type Pushed = [unknown[], InvalidationTier, PushOptions | undefined];

/** Сборщик поставленных ключей для проверки точечной инвалидации доски `board:my_overdue`. */
function recordingBatcher(): { batcher: EchoAwareBatcher; keys: Pushed[] } {
  const keys: Pushed[] = [];
  return {
    keys,
    batcher: {
      push: (key, tier, options) => keys.push([[...key], tier, options]),
      flush: () => {},
      dispose: () => {},
    },
  };
}

const emptyPage: Paginated<TaskListItem> = { items: [], nextCursor: null };

const kanbanKeys = (keys: Pushed[]) =>
  keys.filter(([k]) => k[1] === 'kanban').map(([k]) => JSON.stringify(k));

describe('pushTaskKeys: обновление доски board:my_overdue без F5 (#1511)', () => {
  const overdueBoard = tasksKeys.kanban('board:my_overdue');
  const overdueTypedBoard = tasksKeys.kanban('board:my_overdue|type:t-1');
  const regularBoard = tasksKeys.kanban('board:all_mine');

  /** Кэш с открытыми колонками `board:my_overdue`, типизированной `board:my_overdue|type:...` и обычной доски. */
  function createClient(): QueryClient {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(kanbanColumnKey(overdueBoard, 'system:active'), emptyPage);
    client.setQueryData(kanbanColumnKey(overdueBoard, 'system:backlog'), emptyPage);
    client.setQueryData(kanbanColumnKey(overdueTypedBoard, 'st-1'), emptyPage);
    client.setQueryData(kanbanColumnKey(regularBoard, 'system:active'), emptyPage);
    return client;
  }

  it('task.overdue инвалидирует колонки board:my_overdue, не трогая пустые колонки обычной доски', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, createClient(), TASK_EVENTS.OVERDUE, { taskId: 't-new-overdue' });

    expect(kanbanKeys(keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(overdueBoard, 'system:active')),
        JSON.stringify(kanbanColumnKey(overdueBoard, 'system:backlog')),
        JSON.stringify(kanbanColumnKey(overdueTypedBoard, 'st-1')),
      ].sort(),
    );
  });

  it('task.updated с fields:["deadline"] обновляет board:my_overdue, а смена заголовка — нет', () => {
    const deadline = recordingBatcher();
    pushTaskKeys(deadline.batcher, createClient(), TASK_EVENTS.UPDATED, {
      taskId: 't-new-overdue',
      fields: ['deadline'],
    });
    expect(kanbanKeys(deadline.keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(overdueBoard, 'system:active')),
        JSON.stringify(kanbanColumnKey(overdueBoard, 'system:backlog')),
        JSON.stringify(kanbanColumnKey(overdueTypedBoard, 'st-1')),
      ].sort(),
    );

    const title = recordingBatcher();
    pushTaskKeys(title.batcher, createClient(), TASK_EVENTS.UPDATED, {
      taskId: 't-new-overdue',
      fields: ['title'],
    });
    expect(kanbanKeys(title.keys)).toEqual([]);
  });

  it('task.deadline_soon не вызывает инвалидаций задач/досок (без WS-шторма, #1676)', () => {
    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, createClient(), TASK_EVENTS.DEADLINE_SOON, {
      taskId: 't-soon',
    });
    expect(keys).toEqual([]);
  });

  it('task.updated с fields:["projectId"] при !onBoard обновляет открытый проектный канбан без nextCursor', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const projectBoard = tasksKeys.kanban('project:p-1');
    client.setQueryData(kanbanColumnKey(projectBoard, 'st-1'), emptyPage);
    client.setQueryData(kanbanColumnKey(regularBoard, 'system:active'), emptyPage);

    const { batcher, keys } = recordingBatcher();
    pushTaskKeys(batcher, client, TASK_EVENTS.UPDATED, {
      taskId: 't-moved-in',
      fields: ['projectId'],
    });
    expect(kanbanKeys(keys)).toEqual([JSON.stringify(kanbanColumnKey(projectBoard, 'st-1'))]);
  });

  it('task.updated с фильтруемыми полями при !onBoard обновляет доски с фильтром и поиском, но не реагирует на stageOrder', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const filteredBoard = tasksKeys.kanban('board:all_mine|flt:[{"priority":"high"}]');
    const searchBoard = tasksKeys.kanban('board:all_mine', 'Смета');
    client.setQueryData(kanbanColumnKey(filteredBoard, 'system:active'), emptyPage);
    client.setQueryData(kanbanColumnKey(searchBoard, 'system:active'), emptyPage);
    client.setQueryData(kanbanColumnKey(regularBoard, 'system:active'), emptyPage);

    // Фильтруемое кастомное поле (cf.*) обновляет обе отфильтрованные доски, не трогая обычную.
    const cf = recordingBatcher();
    pushTaskKeys(cf.batcher, client, TASK_EVENTS.UPDATED, {
      taskId: 't-matching-filter',
      fields: ['cf.field-1'],
    });
    expect(kanbanKeys(cf.keys).sort()).toEqual(
      [
        JSON.stringify(kanbanColumnKey(filteredBoard, 'system:active')),
        JSON.stringify(kanbanColumnKey(searchBoard, 'system:active')),
      ].sort(),
    );

    // Смена порядка stageOrder не влияет на условия фильтра/поиска.
    const order = recordingBatcher();
    pushTaskKeys(order.batcher, client, TASK_EVENTS.UPDATED, {
      taskId: 't-matching-filter',
      fields: ['stageOrder'],
    });
    expect(kanbanKeys(order.keys)).toEqual([]);
  });
});
