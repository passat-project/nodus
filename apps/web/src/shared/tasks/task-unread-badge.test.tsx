// @vitest-environment jsdom
import { QueryClient } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { tasksKeys } from '../api/tasks-keys.js';
import { userRelationsKeys } from '../api/user-relations.js';
import { TaskUnreadBadge } from './task-unread-badge.js';
import {
  isMyUnreadKanbanQueryKey,
  isMyUnreadListQueryKey,
  isMyUnreadStageQueryKey,
  patchTaskUnreadInCache,
  resetTaskUnreadDedupe,
} from './task-unread-cache.js';

describe('TaskUnreadBadge и кэш непрочитанных (#2028)', () => {
  afterEach(() => {
    cleanup();
    resetTaskUnreadDedupe();
  });

  it('скрыт при 0 и при одних только quiet-сообщениях (точку не показываем), цвет по приоритету (#2028, #2068)', () => {
    const { container, rerender } = render(
      <TaskUnreadBadge task={{ id: 't-zero', unreadCommentsCount: 0 }} />,
    );
    expect(container.querySelector('[data-task-unread-badge]')).toBeNull();

    // Только quiet-сообщения — бейдж скрыт, тихую точку не рисуем.
    rerender(
      <TaskUnreadBadge
        task={{
          id: 't-quiet',
          unreadCommentsCount: 0,
          unreadCommentsBuckets: { urgent: 0, important: 0, normal: 0, quiet: 3 },
        }}
      />,
    );
    expect(container.querySelector('[data-task-unread-badge]')).toBeNull();
    expect(container.querySelector('[data-slot="quiet-unread-dot"]')).toBeNull();

    // Обычная переписка (normal) — серый счётчик до 999 точным числом.
    rerender(<TaskUnreadBadge task={{ id: 't-124', unreadCommentsCount: 124 }} />);
    expect(screen.getByText('+124')).toBeTruthy();

    rerender(<TaskUnreadBadge task={{ id: 't-big', unreadCommentsCount: 1500 }} />);
    expect(screen.getByText('+999')).toBeTruthy();

    // Важные (упоминание/ответ) — красный счётчик `important`.
    rerender(
      <TaskUnreadBadge
        task={{
          id: 't-imp',
          unreadCommentsCount: 5,
          unreadCommentsBuckets: { urgent: 0, important: 2, normal: 3, quiet: 0 },
        }}
      />,
    );
    expect(screen.getByText('+2')).toBeTruthy();

    // Срочные (`urgent`) — фирменная молния.
    rerender(
      <TaskUnreadBadge
        task={{
          id: 't-urg',
          unreadCommentsCount: 3,
          unreadCommentsBuckets: { urgent: 1, important: 2, normal: 0, quiet: 0 },
        }}
      />,
    );
    expect(container.querySelector('[data-slot="urgent-unread-badge"]')).toBeTruthy();
  });

  it('patchTaskUnreadInCache обновляет listPages и kanbanAll, дедуплицирует ключ и не удваивает после рефетча', () => {
    const qc = new QueryClient();
    const listKey = tasksKeys.listPages({ mode: 'all_mine' });
    const kanbanKey = [...tasksKeys.kanbanAll(), 'board:all_mine', 's-1'];
    const assigneeKey = userRelationsKeys.tasks('u-1');
    qc.setQueryData(listKey, {
      pages: [{ items: [{ id: 't-1', unreadCommentsCount: 2 }], nextCursor: null }],
      pageParams: [null],
    });
    qc.setQueryData(kanbanKey, {
      items: [{ id: 't-1', unreadCommentsCount: 2 }],
      nextCursor: null,
    });
    qc.setQueryData(assigneeKey, {
      items: [{ id: 't-1', unreadCommentsCount: 2 }],
      nextCursor: null,
    });

    patchTaskUnreadInCache(qc, 't-1', (n) => n + 1, 'sent:m-1');
    patchTaskUnreadInCache(qc, 't-1', (n) => n + 1, 'sent:m-1');
    expect(
      (qc.getQueryData(listKey) as { pages: { items: { unreadCommentsCount: number }[] }[] })
        .pages[0]!.items[0]!.unreadCommentsCount,
    ).toBe(3);
    expect(
      (qc.getQueryData(kanbanKey) as { items: { unreadCommentsCount: number }[] }).items[0]!
        .unreadCommentsCount,
    ).toBe(3);
    expect(
      (qc.getQueryData(assigneeKey) as { items: { unreadCommentsCount: number }[] }).items[0]!
        .unreadCommentsCount,
    ).toBe(3);

    patchTaskUnreadInCache(qc, 't-1', () => 0);
    expect(
      (qc.getQueryData(kanbanKey) as { items: { unreadCommentsCount: number }[] }).items[0]!
        .unreadCommentsCount,
    ).toBe(0);
    expect(
      (qc.getQueryData(assigneeKey) as { items: { unreadCommentsCount: number }[] }).items[0]!
        .unreadCommentsCount,
    ).toBe(0);
  });

  it('предикаты my_unread распознают журнал, useScopedTaskPages, канбан и стадии', () => {
    expect(isMyUnreadKanbanQueryKey(['tasks', 'kanban', 'board:my_unread', 's-1'])).toBe(true);
    expect(isMyUnreadKanbanQueryKey(['tasks', 'kanban', 'board:all_mine', 's-1'])).toBe(false);
    expect(isMyUnreadStageQueryKey(['tasks', 'stages', { mode: 'my_unread' }])).toBe(true);
    expect(isMyUnreadStageQueryKey(['tasks', 'stages', { mode: 'all_mine' }])).toBe(false);
    expect(isMyUnreadListQueryKey(['tasks', 'list-pages', { mode: 'my_unread' }])).toBe(true);
    expect(
      isMyUnreadListQueryKey([
        'tasks',
        'list-pages',
        { projectId: 'p-1' },
        'card-tab-scope',
        null,
        { taskFilter: { mode: 'my_unread' } },
      ]),
    ).toBe(true);
    expect(isMyUnreadListQueryKey(['tasks', 'list-pages', { mode: 'all_mine' }])).toBe(false);
  });
});
