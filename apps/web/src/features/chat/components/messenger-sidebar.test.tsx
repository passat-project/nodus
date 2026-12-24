// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ConversationListItem,
  type UserListItem,
} from '@nodus/contracts';

import {
  MESSENGER_SIDEBAR_DEFAULT_WIDTH,
  MESSENGER_SIDEBAR_STORAGE_KEY,
  MessengerSidebar,
} from './messenger-sidebar.js';

vi.mock('./chat-create-trigger.js', () => ({ ChatCreateTrigger: () => null }));
vi.mock('./chat-create-dialog.js', () => ({ ChatCreateDialog: () => null }));
vi.mock('../../../shared/ui/person-avatar.js', () => ({
  PersonAvatar: ({ name }: { name: string }) => <span data-avatar={name} />,
}));

function makePerson(
  id: string,
  displayName: string,
  extra: Partial<UserListItem> = {},
): UserListItem {
  return {
    id,
    displayName,
    avatarUrl: null,
    status: 'active',
    departmentName: null,
    positionName: null,
    ...extra,
  } as UserListItem;
}

function makeConv(id: string, title: string): ConversationListItem {
  return {
    id,
    type: 'group',
    title,
    avatarUrl: null,
    myRole: 'member',
    permissions: {
      changeInfo: 'admin',
      addMembers: 'member',
      removeMembers: 'admin',
      post: 'member',
      manageSettings: 'owner',
    },
    draft: null,
    visibility: 'closed',
    description: null,
    systemKey: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [],
    membersCount: 3,
    lastMessage: null,
    lastActivityAt: null,
    unreadCount: 0,
    unread: EMPTY_UNREAD_BUCKETS,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  };
}

function mountSidebar(overrides: Partial<Parameters<typeof MessengerSidebar>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const props: Parameters<typeof MessengerSidebar>[0] = {
    tab: 'chats',
    workTab: 'chats',
    isMobile: false,
    query: '',
    search: '',
    searchFocused: false,
    unreadOnly: false,
    includeClosed: false,
    projectItems: [],
    projectsLoading: false,
    tabItems: [],
    tabLoading: false,
    peopleMatches: [],
    createKind: null,
    onQueryChange: vi.fn(),
    onSearchFocus: vi.fn(),
    onDismissSearch: vi.fn(),
    onToggleUnreadOnly: vi.fn(),
    onToggleIncludeClosed: vi.fn(),
    onSelectConversation: vi.fn(),
    onRevealAndOpen: vi.fn(),
    onOpenDirectChat: vi.fn(),
    onSelectProject: vi.fn(),
    onLoadMore: vi.fn(),
    onCreateKindChange: vi.fn(),
    ...overrides,
  };
  return render(<MessengerSidebar {...props} />, { wrapper });
}

describe('MessengerSidebar (#1589)', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('не показывает пустую заглушку «Пусто» под найденными сотрудниками, когда бесед 0', () => {
    const person = makePerson('u-1', 'Гринюк (Ермакович) Анна Сергеевна', {
      positionName: 'Инженер',
      departmentName: 'Отдел ГИП',
    });
    mountSidebar({
      query: 'анна',
      search: 'анна',
      peopleMatches: [person],
      tabItems: [],
    });

    expect(screen.getByText('Гринюк (Ермакович) Анна')).not.toBeNull();
    expect(screen.getByText('Инженер')).not.toBeNull();
    expect(screen.getByText('Отдел ГИП')).not.toBeNull();
    expect(screen.queryByText(ui.common.empty)).toBeNull();
    expect(screen.queryByText(ui.chat.searchConversationsEmpty)).toBeNull();
  });

  it('при найденных сотрудниках и общих беседах (member) показывает единый компактный поиск с заголовками', () => {
    const person = makePerson('u-1', 'Анна Ночная');
    const shared = { ...makeConv('c-2', 'Общий чат'), searchMatch: 'member' as const };
    mountSidebar({
      query: 'анна',
      search: 'анна',
      peopleMatches: [person],
      tabItems: [shared],
    });
    expect(screen.getByText(ui.chat.searchPeopleSection)).not.toBeNull();
    expect(screen.getByText(ui.chat.searchMemberChatsSection)).not.toBeNull();
    expect(screen.getByText('Общий чат')).not.toBeNull();
  });

  it('показывает «Ничего не найдено», если при поиске пусты и люди, и беседы', () => {
    mountSidebar({
      query: 'несуществующий',
      search: 'несуществующий',
      peopleMatches: [],
      tabItems: [],
    });
    expect(screen.getByText(ui.chat.searchConversationsEmpty)).not.toBeNull();
  });

  it('при фокусе в пустом поиске показывает полный список сотрудников вместо списка бесед', () => {
    const conv = makeConv('c-1', 'Рабочий чат');
    const person = makePerson('u-2', 'Буркунцова Сузанна');
    const onOpenDirectChat = vi.fn();

    mountSidebar({
      query: '',
      search: '',
      searchFocused: true,
      peopleMatches: [person],
      tabItems: [conv],
      onOpenDirectChat,
    });

    expect(screen.getByText(ui.chat.searchPeopleAll)).not.toBeNull();
    expect(screen.getByText('Буркунцова Сузанна')).not.toBeNull();
    expect(screen.queryByText('Рабочий чат')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Буркунцова Сузанна/ }));
    expect(onOpenDirectChat).toHaveBeenCalledWith('u-2');
  });

  it('при фокусе в пустом поиске показывает «Недавний поиск» над справочником и очищает его (#1827)', () => {
    const person = makePerson('u-2', 'Буркунцова Сузанна');
    const onOpenDirectChat = vi.fn();
    const onSelectConversation = vi.fn();
    const onDismissSearch = vi.fn();
    const onClearRecentSearch = vi.fn();
    const recentSearch = [
      {
        kind: 'user' as const,
        id: 'u-1',
        title: 'Иван Петров',
        positionName: 'Инженер',
        departmentName: 'Отдел ГИП',
        avatarUrl: null,
      },
      {
        kind: 'conversation' as const,
        id: 'c-1',
        title: 'Общий чат',
        subtitle: 'Групповой чат · 5 участников',
        conversationType: 'group' as const,
        avatarUrl: null,
      },
    ];

    mountSidebar({
      query: '',
      search: '',
      searchFocused: true,
      peopleMatches: [person],
      recentSearch,
      onOpenDirectChat,
      onSelectConversation,
      onDismissSearch,
      onClearRecentSearch,
    });

    const recentHeading = screen.getByText(ui.chat.recentSearchTitle);
    const allHeading = screen.getByText(ui.chat.searchPeopleAll);
    expect(recentHeading).not.toBeNull();
    expect(allHeading).not.toBeNull();
    expect(
      Boolean(recentHeading.compareDocumentPosition(allHeading) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: /Иван Петров/ }));
    expect(onOpenDirectChat).toHaveBeenCalledWith('u-1');

    fireEvent.click(screen.getByRole('button', { name: /Общий чат/ }));
    expect(onDismissSearch).toHaveBeenCalledTimes(1);
    expect(onSelectConversation).toHaveBeenCalledWith('c-1', 'group');

    fireEvent.click(screen.getByRole('button', { name: ui.chat.recentSearchClear }));
    expect(onClearRecentSearch).toHaveBeenCalledTimes(1);
  });

  it('при unreadOnly скрывает людей и показывает только непрочитанные чаты или пустое состояние «Новые»', () => {
    const person = makePerson('u-2', 'Буркунцова Сузанна');
    mountSidebar({
      query: '',
      search: '',
      searchFocused: true,
      unreadOnly: true,
      peopleMatches: [person],
      tabItems: [],
    });

    expect(screen.queryByText('Буркунцова Сузанна')).toBeNull();
    expect(screen.getByText(ui.chat.projectSpace.unreadOnlyEmpty)).not.toBeNull();
  });

  it('использует дефолтную ширину 440 px и делит сохранённую ширину между «Чатами» и «Проектами» (#1603)', () => {
    const first = mountSidebar({ tab: 'chats', workTab: 'chats' });
    const asideChats = first.container.querySelector('aside')!;
    expect(asideChats.style.width).toBe(`${MESSENGER_SIDEBAR_DEFAULT_WIDTH}px`);

    // Меняем ширину на вкладке «Чаты» клавишей — сохраняется общий ключ модуля.
    const splitter = screen.getByRole('separator');
    fireEvent.keyDown(splitter, { key: 'ArrowRight', shiftKey: true });
    expect(asideChats.style.width).toBe(`${MESSENGER_SIDEBAR_DEFAULT_WIDTH + 24}px`);
    expect(window.localStorage.getItem(MESSENGER_SIDEBAR_STORAGE_KEY)).toBe(
      String(MESSENGER_SIDEBAR_DEFAULT_WIDTH + 24),
    );
    first.unmount();

    // Открываем вкладку «Проекты» — ширина совпадает до пикселя.
    const second = mountSidebar({ tab: 'projects', workTab: 'projects' });
    const asideProjects = second.container.querySelector('aside')!;
    expect(asideProjects.style.width).toBe(`${MESSENGER_SIDEBAR_DEFAULT_WIDTH + 24}px`);
  });

  it('на мобильном рендерит полноширинную панель без перегородки ресайза', () => {
    mountSidebar({ isMobile: true, tab: 'chats', workTab: 'chats' });
    expect(screen.queryByRole('separator')).toBeNull();
  });
});
