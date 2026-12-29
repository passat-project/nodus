// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

const h = vi.hoisted(() => ({
  copy: vi.fn(async () => undefined),
  conversation: {
    id: 'c-task',
    type: 'task',
    title: 'Задача №1',
    avatarUrl: null,
    myRole: 'member',
    membersPreview: [],
    membersCount: 2,
    permissions: {},
    draft: null,
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  } as unknown as ConversationListItem,
}));

vi.mock('./chat-queries.js', () => ({
  useConversations: () => ({ data: { items: [h.conversation] } }),
}));
vi.mock('./conversation-actions.js', () => ({
  useUpdateConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('./conversation-subtitle.js', () => ({ useConversationSubtitle: () => 'подпись' }));
vi.mock('./vault-api.js', () => ({ useConversationVaultCounts: () => ({ data: null }) }));
vi.mock('./backlinks-api.js', () => ({
  backlinkTargetFromConversation: () => null,
  useEntityBacklinksCount: () => ({ data: null }),
}));
vi.mock('./conversations.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./conversations.js')>()),
  conversationTitle: () => 'Задача №1',
}));
vi.mock('./manage-api.js', () => ({
  useLeaveConversation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteConversation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('sonner', () => ({ toast: vi.fn() }));

import { useAuthStore } from '../auth-store.js';
import { ChatProfilePane } from './chat-profile-pane.js';

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: h.copy },
  });
});

afterEach(cleanup);

describe('ChatProfilePane — копирование ссылки (#1062)', () => {
  it('ссылка несёт вкладку по типу беседы', async () => {
    render(
      <ChatProfilePane
        conversationId={h.conversation.id}
        conversation={h.conversation}
        onOpenVaultType={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Копировать ссылку/ }));
    await waitFor(() =>
      expect(h.copy).toHaveBeenCalledWith(`${window.location.origin}/chat/c-task?tab=projects`),
    );
  });

  it('copyLinkOverride копирует ссылку сущности вместо ссылки беседы (#2001)', async () => {
    const override = `${window.location.origin}/projects?cards=project:p-1`;
    render(
      <ChatProfilePane
        conversationId={h.conversation.id}
        conversation={h.conversation}
        copyLinkOverride={override}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Копировать ссылку/ }));
    await waitFor(() => expect(h.copy).toHaveBeenCalledWith(override));
  });

  it('показывает «Покинуть чат» и «Удалить чат полностью» только при showChatActions и праве core.admin (#1687, #1688)', async () => {
    const groupConv = {
      ...h.conversation,
      id: 'c-group',
      type: 'group',
      systemKey: null,
      myRole: 'member',
    } as ConversationListItem;

    useAuthStore.setState({
      user: { id: 'me', permissions: ['core.admin'] } as never,
    });

    const { rerender } = render(
      <ChatProfilePane conversationId={groupConv.id} conversation={groupConv} />,
    );
    expect(screen.queryByRole('button', { name: 'Покинуть чат' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить чат полностью' })).toBeNull();

    rerender(
      <ChatProfilePane conversationId={groupConv.id} conversation={groupConv} showChatActions />,
    );
    expect(screen.getByRole('button', { name: 'Покинуть чат' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Удалить чат полностью' }));
    // Диалог грузится лениво через React.lazy, поэтому ждём его появления асинхронно.
    const confirmBtn = (await screen.findByRole('button', {
      name: 'Удалить навсегда',
    })) as HTMLButtonElement;
    expect(confirmBtn.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(confirmBtn.disabled).toBe(false);
  });

  it('показывает полное удаление владельцу обычных группы/канала и не показывает участнику и владельцу запрещённых типов (#1876)', () => {
    const base = h.conversation;
    const ownerGroup = {
      ...base,
      id: 'c-group',
      type: 'group',
      systemKey: null,
      myRole: 'owner',
    } as ConversationListItem;
    const ownerChannel = {
      ...base,
      id: 'c-channel',
      type: 'project_channel',
      project: null,
      systemKey: null,
      myRole: 'owner',
    } as ConversationListItem;
    const forbidden = [
      {
        ...base,
        id: 'c-direct',
        type: 'direct',
        membersPreview: [{ id: 'peer', displayName: 'Коллега' }],
        myRole: 'owner',
      },
      { ...ownerGroup, id: 'c-system', systemKey: 'company_general' },
      {
        ...ownerChannel,
        id: 'c-project-channel',
        project: { id: 'p-1', code: 'P', name: 'Проект' },
      },
      { ...base, id: 'c-task-owner', type: 'task', myRole: 'owner' },
    ] as ConversationListItem[];

    useAuthStore.setState({ user: { id: 'me', permissions: [] } as never });

    const { rerender } = render(
      <ChatProfilePane conversationId={ownerGroup.id} conversation={ownerGroup} showChatActions />,
    );
    expect(screen.getByRole('button', { name: 'Удалить чат полностью' })).toBeTruthy();

    rerender(
      <ChatProfilePane
        conversationId={ownerChannel.id}
        conversation={ownerChannel}
        showChatActions
      />,
    );
    expect(screen.getByRole('button', { name: 'Удалить канал полностью' })).toBeTruthy();

    for (const item of forbidden) {
      rerender(<ChatProfilePane conversationId={item.id} conversation={item} showChatActions />);
      expect(screen.queryByRole('button', { name: /Удалить (чат|канал) полностью/ })).toBeNull();
    }

    const memberGroup = { ...ownerGroup, myRole: 'member' } as ConversationListItem;
    rerender(
      <ChatProfilePane
        conversationId={memberGroup.id}
        conversation={memberGroup}
        showChatActions
      />,
    );
    expect(screen.queryByRole('button', { name: 'Удалить чат полностью' })).toBeNull();
  });

  it('сбрасывает открытый диалог удаления при живом отзыве права owner, чтобы он не открылся при возврате права (#1876)', async () => {
    const ownerGroup = {
      ...h.conversation,
      id: 'c-group-live',
      type: 'group',
      systemKey: null,
      myRole: 'owner',
    } as ConversationListItem;
    const memberGroup = { ...ownerGroup, myRole: 'member' } as ConversationListItem;

    useAuthStore.setState({ user: { id: 'me', permissions: [] } as never });
    const { rerender } = render(
      <ChatProfilePane conversationId={ownerGroup.id} conversation={ownerGroup} showChatActions />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Удалить чат полностью' }));
    expect(await screen.findByText('Удалить чат полностью?')).toBeTruthy();

    rerender(
      <ChatProfilePane
        conversationId={memberGroup.id}
        conversation={memberGroup}
        showChatActions
      />,
    );
    expect(screen.queryByText('Удалить чат полностью?')).toBeNull();

    // При возврате роли owner диалог НЕ должен открываться самопроизвольно.
    rerender(
      <ChatProfilePane conversationId={ownerGroup.id} conversation={ownerGroup} showChatActions />,
    );
    expect(screen.queryByText('Удалить чат полностью?')).toBeNull();
  });

  it('строка «Избранное» скрыта при 0 и открывается при наличии закладок', () => {
    const onOpenFavorites = vi.fn();
    const { rerender } = render(
      <ChatProfilePane
        conversationId={h.conversation.id}
        conversation={h.conversation}
        favoritesCount={0}
        onOpenFavorites={onOpenFavorites}
      />,
    );
    expect(screen.queryByRole('button', { name: /Избранное/ })).toBeNull();

    rerender(
      <ChatProfilePane
        conversationId={h.conversation.id}
        conversation={h.conversation}
        favoritesCount={3}
        onOpenFavorites={onOpenFavorites}
      />,
    );
    const button = screen.getByRole('button', { name: /Избранное/ });
    expect(button.textContent).toContain('3');
    fireEvent.click(button);
    expect(onOpenFavorites).toHaveBeenCalledTimes(1);
  });
});
