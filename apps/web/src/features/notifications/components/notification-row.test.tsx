// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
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
});
