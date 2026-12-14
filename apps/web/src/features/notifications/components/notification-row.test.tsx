// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type Notification, type NotificationPriority } from '@nodus/contracts';

import { NotificationRow } from './notification-row.js';

afterEach(cleanup);

function makeNotification(priority: NotificationPriority): Notification {
  return {
    id: `n-${priority}`,
    seq: 1,
    priority,
    kind: priority === 'urgent' ? 'urgent.message' : 'chat.mention',
    sourceType: 'conversation',
    sourceId: '00000000-0000-4000-8000-0000000000a1',
    actor: { id: 'u1', displayName: 'Иван Петров', avatarUrl: null },
    preview: 'Проверьте документ',
    urgentText: null,
    conversationId: '00000000-0000-4000-8000-0000000000a1',
    conversationTitle: 'Проект А',
    messageId: null,
    threadRootId: null,
    createdAt: '2026-12-14T10:00:00.000Z',
    readAt: null,
    ackAt: null,
  };
}

describe('NotificationRow — маркировка 4 уровней важности (#1511)', () => {
  it('urgent показывает чип «Срочно» с фирменным цветом, high — красный чип «Важно»', () => {
    const { rerender } = render(
      <NotificationRow
        group={{ key: 'k1', latest: makeNotification('urgent'), count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.notifications.priorityUrgent).className).toContain('text-primary');

    rerender(
      <NotificationRow
        group={{ key: 'k2', latest: makeNotification('high'), count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.notifications.priorityHigh).className).toContain('text-danger');
  });

  it('medium и low отображаются спокойными точками без кричащих цветов', () => {
    const { container, rerender } = render(
      <NotificationRow
        group={{ key: 'k3', latest: makeNotification('medium'), count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-priority="medium"]')).toBeTruthy();

    rerender(
      <NotificationRow
        group={{ key: 'k4', latest: makeNotification('low'), count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-priority="low"]')).toBeTruthy();
  });
});
