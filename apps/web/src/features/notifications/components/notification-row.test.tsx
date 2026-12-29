// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type Notification, type NotificationPriority } from '@nodus/contracts';

import { stubLoadedImage } from '../../../test/stub-loaded-image.js';
import { NotificationRow } from './notification-row.js';

let restoreImage: (() => void) | null = null;

afterEach(() => {
  restoreImage?.();
  restoreImage = null;
  cleanup();
});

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

describe('NotificationRow — маркировка важности и отображение карточек (#1511, #1626)', () => {
  it('urgent показывает чип «Срочно» с фирменным цветом, а high/medium/low — спокойные нейтральные точки без красного «Важно»', () => {
    const { container, rerender } = render(
      <NotificationRow
        group={{ key: 'k1', latest: makeNotification('urgent'), count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.getByText(ui.notifications.priorityUrgent).className).toContain('text-primary');

    for (const p of ['high', 'medium', 'low'] as const) {
      rerender(
        <NotificationRow
          group={{ key: `k-${p}`, latest: makeNotification(p), count: 1 }}
          onOpen={vi.fn()}
        />,
      );
      expect(screen.queryByText(ui.notifications.priorityHigh)).toBeNull();
      const mark = container.querySelector(`[data-priority="${p}"]`);
      expect(mark).toBeTruthy();
      expect(mark?.className).not.toContain('text-danger');
      expect(mark?.className).not.toContain('bg-danger');
    }
  });

  it('подставляет реальный avatarUrl сотрудника в PersonAvatar при наличии фото', () => {
    restoreImage = stubLoadedImage();
    const withPhoto: Notification = {
      ...makeNotification('high'),
      actor: {
        id: 'u1',
        displayName: 'Иван Петров',
        avatarUrl: 'https://files.nodus.local/avatar/ivan.webp',
      },
    };
    const { container } = render(
      <NotificationRow group={{ key: 'k-photo', latest: withPhoto, count: 1 }} onOpen={vi.fn()} />,
    );
    const img = container.querySelector('[data-slot="avatar"] img');
    expect(img?.getAttribute('src')).toBe('https://files.nodus.local/avatar/ivan.webp');
    expect(img?.getAttribute('alt')).toBe('Иван Петров');
  });

  it('просрочка срока без автора: показывает иконку события вместо N, название сверху и причину снизу без кода ПП-', () => {
    const deadlineItem: Notification = {
      ...makeNotification('high'),
      id: 'n-deadline',
      kind: 'action.deadline',
      sourceType: 'task',
      actor: null,
      preview: 'ПП-14784 · Разработать платформу NormaCore · до 14.12 18:00',
      conversationId: null,
      conversationTitle: null,
    };
    const { container } = render(
      <NotificationRow
        group={{ key: 'k-deadline', latest: deadlineItem, count: 1 }}
        onOpen={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-kind-icon="action.deadline"]')).toBeTruthy();
    expect(screen.getByText('Разработать платформу NormaCore')).toBeTruthy();
    expect(screen.getByText(/Истёк срок выполнения задачи · был до 14\.12 18:00/)).toBeTruthy();
    expect(screen.queryByText(/ПП-14784/)).toBeNull();
  });

  it('показывает быструю кнопку «Прочитано» только для непрочитанных не-urgent строк и вызывает onMarkRead без onOpen (#2021)', () => {
    const onOpen = vi.fn();
    const onMarkRead = vi.fn();
    const { rerender } = render(
      <NotificationRow
        group={{ key: 'k-unread', latest: makeNotification('medium'), count: 1 }}
        onOpen={onOpen}
        onMarkRead={onMarkRead}
      />,
    );
    const btn = screen.getByRole('button', { name: ui.notifications.markReadAction });
    fireEvent.click(btn);
    expect(onMarkRead).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    // Для срочных (urgent) и уже прочитанных быстрая галочка скрыта.
    rerender(
      <NotificationRow
        group={{ key: 'k-urgent', latest: makeNotification('urgent'), count: 1 }}
        onOpen={onOpen}
        onMarkRead={onMarkRead}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.notifications.markReadAction })).toBeNull();

    rerender(
      <NotificationRow
        group={{
          key: 'k-read',
          latest: { ...makeNotification('medium'), readAt: '2026-12-14T11:00:00.000Z' },
          count: 1,
        }}
        onOpen={onOpen}
        onMarkRead={onMarkRead}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.notifications.markReadAction })).toBeNull();
  });

  it('различает источники чат-уведомлений (личка, группа, чат задачи) и резервирует единый правый слот для urgent и обычных строк (#2021)', () => {
    const onMarkRead = vi.fn();
    const { container, rerender } = render(
      <NotificationRow
        group={{
          key: 'k-direct',
          latest: {
            ...makeNotification('high'),
            kind: 'chat.direct_message',
            conversationTitle: null,
          },
          count: 1,
        }}
        onOpen={vi.fn()}
        onMarkRead={onMarkRead}
      />,
    );
    expect(container.querySelector('[data-chat-source="direct"]')).toBeTruthy();
    expect(screen.getByText(ui.notifications.chatSourceDirect)).toBeTruthy();
    expect(container.querySelector('button')?.className).toContain('pr-12');

    // Срочное в «Новые» тоже держит pr-12, чтобы столбец времени не прыгал относительно других строк.
    rerender(
      <NotificationRow
        group={{
          key: 'k-urgent-direct',
          latest: { ...makeNotification('urgent'), conversationTitle: null },
          count: 1,
        }}
        onOpen={vi.fn()}
        onMarkRead={onMarkRead}
      />,
    );
    expect(container.querySelector('[data-chat-source="direct"]')).toBeTruthy();
    expect(container.querySelector('button')?.className).toContain('pr-12');

    rerender(
      <NotificationRow
        group={{
          key: 'k-task-chat',
          latest: {
            ...makeNotification('medium'),
            kind: 'chat.task_message',
            conversationTitle: 'Согласовать КР-2',
          },
          count: 1,
        }}
        onOpen={vi.fn()}
        onMarkRead={onMarkRead}
      />,
    );
    expect(container.querySelector('[data-chat-source="task"]')).toBeTruthy();
    expect(
      screen.getByText(`${ui.notifications.chatSourceTaskChat} · Согласовать КР-2`),
    ).toBeTruthy();
  });
});
