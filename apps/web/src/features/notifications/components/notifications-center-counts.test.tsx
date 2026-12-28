// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { Notification, NotificationPage, NotificationSummary } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { useNotificationDetailStore } from '../model/detail-store.js';
import { NotificationsCenterDialog } from './notifications-center-dialog.js';

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => vi.fn(),
}));
vi.mock('../../../shared/api-client.js', () => ({
  api: vi.fn(),
}));

const BASE_TIME = new Date().toISOString();

function makeNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    seq: 10,
    priority: 'high',
    kind: 'chat.mention',
    sourceType: 'message',
    sourceId: '22222222-2222-4222-8222-222222222222',
    actor: { id: 'u1', displayName: 'Анна Петрова', avatarUrl: null },
    preview: 'Проверьте смету',
    urgentText: null,
    conversationId: '33333333-3333-4333-8333-333333333333',
    conversationTitle: 'Проект Север',
    messageId: '44444444-4444-4444-8444-444444444444',
    threadRootId: null,
    createdAt: BASE_TIME,
    readAt: null,
    ackAt: null,
    ...overrides,
  };
}

function renderWithQuery(uiNode: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{uiNode}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  vi.mocked(api).mockReset();
  useNotificationDetailStore.getState().reset();
});

describe('NotificationsCenterDialog: стабильные счётчики вкладок и пагинация (#1967)', () => {
  it('при 60+ уведомлениях счётчики системных вкладок берут точную сводку и не прыгают после «Показать ещё»', async () => {
    const firstPage = Array.from({ length: 50 }, (_, idx) =>
      makeNotification({
        id: `10000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        sourceType: idx < 10 ? 'message' : 'task',
        sourceId: `30000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        conversationId:
          idx < 10 ? `50000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}` : null,
        seq: 100 - idx,
        priority: idx < 21 ? 'high' : 'medium',
        kind: idx < 10 ? 'chat.mention' : 'action.assignment',
        preview: `Событие #${idx + 1}`,
      }),
    );
    const secondPage = Array.from({ length: 12 }, (_, idx) =>
      makeNotification({
        id: `20000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        sourceType: 'task',
        sourceId: `40000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        conversationId: null,
        seq: 50 - idx,
        priority: 'high',
        kind: 'action.assignment',
        preview: `Событие #${51 + idx}`,
      }),
    );
    const summary: NotificationSummary = {
      attention: 62,
      urgent: 0,
      high: 33,
      medium: 29,
      low: 0,
      mentions: 10,
    };

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) return summary;
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=attention')) {
        if (path.includes('cursor=51')) {
          return { items: secondPage, nextCursor: null, lastSeq: 50 } satisfies NotificationPage;
        }
        return { items: firstPage, nextCursor: '51', lastSeq: 100 } satisfies NotificationPage;
      }
      if (path.includes('filter=all')) {
        return { items: firstPage, nextCursor: '51', lastSeq: 100 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    await screen.findByText(/Событие #1$/);
    const allTab = screen.getByRole('tab', { name: new RegExp(`^${ui.notifications.pillAll}`) });
    const highTab = screen.getByRole('tab', { name: new RegExp(`^${ui.notifications.pillHigh}`) });
    const mentionsTab = screen.getByRole('tab', {
      name: new RegExp(`^${ui.notifications.pillMentions}`),
    });

    expect(allTab.textContent).toContain('62');
    expect(highTab.textContent).toContain('33');
    expect(mentionsTab.textContent).toContain('10');

    fireEvent.click(screen.getByRole('button', { name: ui.notifications.loadMore }));
    await screen.findByText(/Событие #62/);

    expect(allTab.textContent).toContain('62');
    expect(highTab.textContent).toContain('33');
    expect(mentionsTab.textContent).toContain('10');

    fireEvent.click(screen.getByRole('radio', { name: ui.notifications.modeHistory }));
    await waitFor(() => {
      expect(allTab.textContent).toBe(ui.notifications.pillAll);
      expect(highTab.textContent).toBe(ui.notifications.pillHigh);
    });
  });

  it('если на вкладке со счётчиком > 0 записи лежат на следующей странице, в пустом состоянии доступна кнопка «Показать ещё»', async () => {
    const firstPage = [
      makeNotification({
        id: '50000000-0000-4000-8000-000000000001',
        sourceType: 'task',
        sourceId: '60000000-0000-4000-8000-000000000001',
        conversationId: null,
        seq: 20,
        priority: 'medium',
        kind: 'action.assignment',
        preview: 'Обычное на первой странице',
      }),
    ];
    const secondPage = [
      makeNotification({
        id: '50000000-0000-4000-8000-000000000002',
        sourceType: 'task',
        sourceId: '60000000-0000-4000-8000-000000000002',
        conversationId: null,
        seq: 10,
        priority: 'high',
        kind: 'action.assignment',
        preview: 'Важное со второй страницы',
      }),
    ];

    vi.mocked(api).mockImplementation(async (url) => {
      const path = String(url);
      if (path.includes('/notifications/summary')) {
        return { attention: 2, urgent: 0, high: 1, medium: 1, low: 0, mentions: 0 };
      }
      if (path.includes('/notifications/settings')) {
        return { dndEnabled: true, dndStart: '22:00', dndEnd: '08:00' };
      }
      if (path.includes('filter=attention')) {
        if (path.includes('cursor=20')) {
          return { items: secondPage, nextCursor: null, lastSeq: 10 } satisfies NotificationPage;
        }
        return { items: firstPage, nextCursor: '20', lastSeq: 20 } satisfies NotificationPage;
      }
      return { items: [], nextCursor: null, lastSeq: 0 } satisfies NotificationPage;
    });

    useNotificationDetailStore.getState().openCenter();
    renderWithQuery(<NotificationsCenterDialog />);

    await screen.findByText('Обычное на первой странице');
    fireEvent.click(screen.getByRole('tab', { name: new RegExp(`^${ui.notifications.pillHigh}`) }));

    const loadMore = await screen.findByRole('button', { name: ui.notifications.loadMore });
    fireEvent.click(loadMore);

    await screen.findByText('Важное со второй страницы');
  });
});
