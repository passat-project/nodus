// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

const h = vi.hoisted(() => ({ api: vi.fn(async () => ({})), toast: vi.fn() }));
vi.mock('../../../shared/api-client.js', () => ({ api: h.api }));
vi.mock('sonner', () => ({ toast: h.toast }));

import { ConversationMenu } from './conversation-menu.js';

afterEach(() => {
  cleanup();
  h.api.mockClear();
  h.toast.mockClear();
});

describe('ConversationMenu — «Скрыть» (#1092)', () => {
  it('после скрытия — подсказка, как вернуть, с отменой', async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            { id: 'c1', pinned: false, muted: false, snoozed: false } as ConversationListItem
          }
        >
          <div>беседа</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('беседа'));
    fireEvent.click(await screen.findByText(ui.chat.convMenuHide));

    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(h.api).toHaveBeenCalledWith('/chat/conversations/c1', {
      method: 'PATCH',
      body: { hidden: true },
    });
    const [text, options] = h.toast.mock.calls[0] as unknown as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(text).toBe(ui.chat.convHiddenToast);
    options.action.onClick();
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c1', {
        method: 'PATCH',
        body: { hidden: false },
      }),
    );
  });

  it('для группы показывает «Покинуть чат» и НЕ показывает «Удалить чат полностью» (#1687, #1688)', async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            {
              id: 'c-group',
              type: 'group',
              systemKey: null,
              pinned: false,
              muted: false,
              snoozed: false,
              membersPreview: [],
              myRole: 'member',
            } as unknown as ConversationListItem
          }
        >
          <div>группа</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('группа'));
    expect(await screen.findByText(ui.chat.leaveChat)).toBeTruthy();
    expect(screen.queryByText(ui.chat.adminDeleteChat)).toBeNull();
  });

  it('открывает Telegram-подменю «Уведомления» и отправляет режим «Без звука» (#2021)', async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            {
              id: 'c-mute',
              pinned: false,
              muted: false,
              mutedUntil: null,
              muteMode: 'all',
              snoozed: false,
            } as ConversationListItem
          }
        >
          <div>чат-тишина</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('чат-тишина'));
    const trigger = await screen.findByText(ui.chat.convMenuNotifications);
    fireEvent.pointerMove(trigger);
    fireEvent.click(trigger);

    fireEvent.click(await screen.findByText(ui.chat.convMenuMuteSoundOnly));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-mute', {
        method: 'PATCH',
        body: { muteMode: 'sound_only' },
      }),
    );
  });

  it('для заглушённого чата показывает «Включить уведомления» и сбрасывает тишину (#2021)', async () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            {
              id: 'c-mute',
              pinned: false,
              muted: true,
              mutedUntil: null,
              muteMode: 'all',
              snoozed: false,
            } as ConversationListItem
          }
        >
          <div>чат-тишина</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
    fireEvent.contextMenu(screen.getByText('чат-тишина'));
    const trigger = await screen.findByText(ui.chat.convMenuNotifications);
    fireEvent.pointerMove(trigger);
    fireEvent.click(trigger);

    fireEvent.click(await screen.findByText(ui.chat.convMenuUnmuteAll));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-mute', {
        method: 'PATCH',
        body: { muted: false, mutedUntil: null, muteMode: 'all' },
      }),
    );
  });

  it('подменю «Уведомления» отправляет временный mute на 1 час и до завтра (#2021)', async () => {
    const client = new QueryClient();
    const makeNode = () => (
      <QueryClientProvider client={client}>
        <ConversationMenu
          conversation={
            {
              id: 'c-temp',
              pinned: false,
              muted: false,
              mutedUntil: null,
              muteMode: 'all',
              snoozed: false,
            } as ConversationListItem
          }
        >
          <div>чат-время</div>
        </ConversationMenu>
      </QueryClientProvider>
    );

    const { unmount } = render(makeNode());
    fireEvent.contextMenu(screen.getByText('чат-время'));
    const t1 = await screen.findByText(ui.chat.convMenuNotifications);
    fireEvent.pointerMove(t1);
    fireEvent.click(t1);
    fireEvent.click(await screen.findByText(ui.chat.convMenuMute1h));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-temp', {
        method: 'PATCH',
        body: { mutedUntil: expect.any(String) },
      }),
    );
    unmount();

    h.api.mockClear();
    render(makeNode());
    fireEvent.contextMenu(screen.getByText('чат-время'));
    const t2 = await screen.findByText(ui.chat.convMenuNotifications);
    fireEvent.pointerMove(t2);
    fireEvent.click(t2);
    fireEvent.click(await screen.findByText(ui.chat.convMenuMuteTomorrow));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-temp', {
        method: 'PATCH',
        body: { mutedUntil: expect.any(String) },
      }),
    );
  });
});

describe('ConversationMenu — «Посмотреть позже» (#1960)', () => {
  function renderMenu(conversation: Partial<ConversationListItem>, label: string) {
    const client = new QueryClient();
    return render(
      <QueryClientProvider client={client}>
        <ConversationMenu conversation={conversation as ConversationListItem}>
          <div>{label}</div>
        </ConversationMenu>
      </QueryClientProvider>,
    );
  }

  it('у отмеченной всегда есть «Убрать отметку», включая непрочитанную; на непрочитанной без отметки пункта нет', async () => {
    h.api.mockClear();
    renderMenu(
      { id: 'c-read', type: 'group', pinned: false, muted: false, snoozed: true, unreadCount: 0 },
      'беседа',
    );
    fireEvent.contextMenu(screen.getByText('беседа'));
    fireEvent.click(await screen.findByText(ui.chat.convMenuUnsnooze));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-read', {
        method: 'PATCH',
        body: { snoozed: false },
      }),
    );
    cleanup();

    h.api.mockClear();
    renderMenu(
      {
        id: 'c-snoozed-unread',
        type: 'group',
        pinned: false,
        muted: false,
        snoozed: true,
        unreadCount: 2,
      },
      'отмеченная непрочитанная',
    );
    fireEvent.contextMenu(screen.getByText('отмеченная непрочитанная'));
    fireEvent.click(await screen.findByText(ui.chat.convMenuUnsnooze));
    await vi.waitFor(() =>
      expect(h.api).toHaveBeenCalledWith('/chat/conversations/c-snoozed-unread', {
        method: 'PATCH',
        body: { snoozed: false },
      }),
    );
    cleanup();

    renderMenu(
      {
        id: 'c-unread',
        type: 'group',
        pinned: false,
        muted: false,
        snoozed: false,
        unreadCount: 1,
      },
      'непрочитанная',
    );
    fireEvent.contextMenu(screen.getByText('непрочитанная'));
    expect(screen.queryByText(ui.chat.convMenuViewLater)).toBeNull();
  });
});
