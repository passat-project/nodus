// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ConversationListItem,
  type Paginated,
  type UserListItem,
} from '@nodus/contracts';

const mockState = vi.hoisted(() => ({
  navigate: vi.fn(),
  api: vi.fn(),
  cards: undefined as string | undefined,
}));

// Роутер (useRailHidden/useCardStack) — вне RouterProvider подменяем:
// useRouterState возвращает результат select по реальной сигнатуре.
vi.mock('@tanstack/react-router', () => ({
  useRouterState: (opts?: { select?: (s: unknown) => unknown }) =>
    opts?.select
      ? opts.select({ location: { pathname: '/home' } })
      : { location: { pathname: '/home' } },
  useSearch: (opts?: { select?: (s: { cards?: string; occ?: string }) => unknown }) =>
    opts?.select ? opts.select({ cards: mockState.cards }) : { cards: mockState.cards },
  useNavigate: () => mockState.navigate,
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('../../shared/api-client.js', () => ({
  api: (...args: unknown[]) => mockState.api(...args),
}));

import { usersListKey } from '../../shared/api/users-list.js';
import { useAuthStore } from '../../shared/auth-store.js';
import { chatKeys } from '../../shared/chat/chat-keys.js';
import { usePresenceStore } from '../../shared/socket/presence-store.js';
import { RightRail } from './right-rail.js';

/**
 * Служебная полоса после #1021 и #1657: список бесед и активных сотрудников до низа
 * с приоритетом уведомлений сверху и сортировкой по присутствию в состоянии покоя.
 */

const conversation = (): ConversationListItem =>
  ({
    id: 'c1',
    type: 'group',
    title: 'Рабочая беседа',
    unreadCount: 0,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    snoozed: false,
    myLastReadSeq: 1,
    lastMessage: null,
    lastActivityAt: null,
    pinned: false,
    readOnly: false,
    membersPreview: [],
  }) as unknown as ConversationListItem;

const directWith = (
  id: string,
  peerId: string,
  displayName: string,
  extra?: Partial<ConversationListItem>,
): ConversationListItem =>
  ({
    ...conversation(),
    id,
    type: 'direct',
    title: null,
    membersPreview: [{ id: peerId, displayName, avatarUrl: null }],
    ...extra,
  }) as ConversationListItem;

const activeUser = (id: string, displayName: string): UserListItem => ({
  id,
  displayName,
  status: 'active',
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@nodus.by`,
  managerId: null,
  departmentId: null,
  positionId: null,
});

beforeEach(() => {
  mockState.navigate.mockReset();
  mockState.api.mockReset();
  mockState.api.mockImplementation(async (path: string) => {
    if (path === '/chat/conversations') return { items: [], nextCursor: null };
    if (path.startsWith('/directory/users')) return { items: [], nextCursor: null };
    return undefined;
  });
  mockState.cards = undefined;
  usePresenceStore.getState().reset();
});

afterEach(() => {
  cleanup();
  usePresenceStore.getState().reset();
});

function renderRail(items: ConversationListItem[], users: UserListItem[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData<Paginated<ConversationListItem>>(chatKeys.conversations(), {
    items,
    nextCursor: null,
  });
  client.setQueryData<Paginated<UserListItem>>(usersListKey, {
    items: users,
    nextCursor: null,
  });
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: 'test',
    user: { id: 'me-1', email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RightRail />
        </TooltipProvider>
      </QueryClientProvider>,
    ),
  };
}

describe('RightRail — экспресс-мессенджер (#1021, #1511, #1657)', () => {
  it('беседы рендерятся строками с тултипом имени', () => {
    renderRail([conversation(), { ...conversation(), id: 'c2', title: 'Вторая беседа' }]);
    expect(screen.getByTitle('Рабочая беседа')).toBeTruthy();
    expect(screen.getByTitle('Вторая беседа')).toBeTruthy();
  });

  it('кнопки-робота внизу полосы НЕТ (вход — топбар) и градиента-затухания тоже', () => {
    renderRail([conversation()]);
    expect(screen.queryByRole('button', { name: ui.assistant.openHint })).toBeNull();
    expect(screen.queryByRole('button', { name: ui.assistant.close })).toBeNull();
    expect(document.querySelector('.bg-gradient-to-t')).toBeNull();
  });

  it('чат задачи и чат письма в полосу не попадают', () => {
    renderRail([
      conversation(),
      { ...conversation(), id: 't1', type: 'task', title: 'Чат задачи' },
      { ...conversation(), id: 'l1', type: 'letter', title: 'Чат письма' },
    ]);
    expect(screen.getByTitle('Рабочая беседа')).toBeTruthy();
    expect(screen.queryByTitle('Чат задачи')).toBeNull();
    expect(screen.queryByTitle('Чат письма')).toBeNull();
  });

  it('личный чат: красный счётчик справа сверху, точка присутствия 7px справа снизу (#1225, #1511)', () => {
    usePresenceStore.getState().setStatus('peer-1', 'away');
    const direct = directWith('d1', 'peer-1', 'Борис Ночной', {
      unreadCount: 3,
      unread: { urgent: 0, important: 3, normal: 0, quiet: 0 },
    });
    const { container } = renderRail([direct, conversation()]);

    const badge = screen.getByText('3').parentElement!;
    expect(badge.className).toContain('-top-1');
    expect(badge.className).toContain('-right-1');
    expect(badge.className).toContain('bg-danger');

    // Компактная точка присутствия (7px) — в правом нижнем углу, только у личного чата.
    const dots = container.querySelectorAll('[data-presence]');
    expect(dots).toHaveLength(1);
    expect(dots[0]?.getAttribute('data-presence')).toBe('away');
    expect(dots[0]?.className).toContain('size-[7px]');
    expect(dots[0]?.className).toContain('ring-background');
  });

  it('групповой чат — серый счётчик, срочный чат — градиентный ободок без счётчика, приоритетная сортировка (#1511)', () => {
    const groupNormal = {
      ...conversation(),
      id: 'g1',
      title: 'Общий компании',
      unreadCount: 5,
      unread: { urgent: 0, important: 0, normal: 5, quiet: 0 },
    };
    const urgentDirect = directWith('d2', 'peer-2', 'Директор', {
      unreadCount: 1,
      unread: { urgent: 1, important: 0, normal: 0, quiet: 0 },
    });
    const pinnedGroup = {
      ...conversation(),
      id: 'g-pin',
      title: 'Закреплённая',
      pinned: true,
    };
    const notes = {
      ...conversation(),
      id: 'notes-1',
      type: 'direct' as const,
      title: null,
      membersPreview: [{ id: 'me-1', displayName: 'Я Сам', avatarUrl: null }],
    };
    const { container } = renderRail([groupNormal, urgentDirect, pinnedGroup, notes]);

    const normalBadge = screen.getByText('5');
    expect(normalBadge.className).not.toContain('bg-danger');
    // Срочное в правой панели — вращающийся градиентный ободок без числового счётчика.
    expect(container.querySelector('[data-slot="urgent-avatar-ring"]')).toBeTruthy();
    expect(screen.queryByText('1')).toBeNull();
    // Порядок: Избранное → закреплённые → срочные → серые.
    const titles = [...container.querySelectorAll('button')].map((b) => b.getAttribute('title'));
    expect(titles).toEqual([ui.chat.notes, 'Закреплённая', 'Директор', 'Общий компании']);
  });

  it('в состоянии покоя и с новыми коллегами рендерит точки присутствия в порядке online → away → без индикатора (#1657)', () => {
    usePresenceStore.getState().setStatus('u-on', 'online');
    usePresenceStore.getState().setStatus('u-away', 'away');
    const offline = directWith('d-off', 'u-off', 'Олег Офлайнов', {
      lastActivityAt: '2026-12-17T12:00:00.000Z',
    });
    const away = directWith('d-away', 'u-away', 'Анна Отойдённая', {
      lastActivityAt: '2026-12-17T10:00:00.000Z',
    });
    const { container } = renderRail([offline, away], [activeUser('u-on', 'Борис Онлайн')]);

    const titles = [...container.querySelectorAll('button')].map((b) => b.getAttribute('title'));
    expect(titles).toEqual(['Борис Онлайн', 'Анна Отойдённая', 'Олег Офлайнов']);
    const dots = [...container.querySelectorAll('[data-presence]')].map((d) =>
      d.getAttribute('data-presence'),
    );
    expect(dots).toEqual(['online', 'away']);
  });

  it('клик по активному сотруднику без диалога создаёт/находит личку, раскрывает hidden и открывает карточку (#1657)', async () => {
    usePresenceStore.getState().setStatus('u-new', 'online');
    const createdConv = directWith('conv-new-1', 'u-new', 'Мария Новая', { hidden: true });
    mockState.api
      .mockResolvedValueOnce(createdConv)
      .mockResolvedValueOnce({ ...createdConv, hidden: false });

    const { client } = renderRail([], [activeUser('u-new', 'Мария Новая')]);
    const button = screen.getByTitle('Мария Новая');

    // Двойной быстрый клик пока запрос в полёте не должен плодить второй POST.
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => {
      expect(mockState.navigate).toHaveBeenCalledTimes(1);
    });

    expect(mockState.api).toHaveBeenNthCalledWith(1, '/chat/conversations/direct/u-new', {
      method: 'POST',
    });
    expect(mockState.api).toHaveBeenNthCalledWith(2, '/chat/conversations/conv-new-1', {
      method: 'PATCH',
      body: { hidden: false },
    });
    expect(client.getQueryData(chatKeys.conversation('conv-new-1'))).toMatchObject({
      id: 'conv-new-1',
      hidden: false,
    });
  });

  it('при отключённом модуле chat (I10) полоса скрыта, сотрудники не рендерятся и справочник не запрашивается', () => {
    usePresenceStore.getState().setStatus('u-new', 'online');
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'test',
      user: {
        id: 'me-1',
        email: 'me@nodus.by',
        displayName: 'Я Сам',
        permissions: [],
        modules: ['tasks'],
      },
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RightRail />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(container.querySelector('aside')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(mockState.api).not.toHaveBeenCalled();
  });

  it('при закрытии мессенджера во время полёта POST использует актуальный stack и открывает новую карточку (#1657)', async () => {
    const oldId = '00000000-0000-4000-8000-000000000001';
    const nextId = '00000000-0000-4000-8000-000000000002';
    usePresenceStore.getState().setStatus('u-race', 'online');
    mockState.cards = `messenger:${oldId}`;
    let resolvePost!: (value: ConversationListItem) => void;
    mockState.api.mockImplementationOnce(
      () =>
        new Promise<ConversationListItem>((resolve) => {
          resolvePost = resolve;
        }),
    );

    const { rerender, client } = renderRail([], [activeUser('u-race', 'Игорь Гонка')]);
    fireEvent.click(screen.getByTitle('Игорь Гонка'));

    // Пока POST летит, пользователь закрыл прежнюю карточку мессенджера.
    mockState.cards = undefined;
    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RightRail />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    resolvePost(directWith(nextId, 'u-race', 'Игорь Гонка'));
    await waitFor(() => {
      expect(mockState.navigate).toHaveBeenCalledTimes(1);
    });
    // Должен вызваться openCard (без replace: true), а не replaceTop поверх пустого стека.
    const navCall = mockState.navigate.mock.calls[0]?.[0] as {
      replace?: boolean;
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(navCall.replace).toBeUndefined();
    expect(navCall.search({})).toMatchObject({ cards: `messenger:${nextId}` });
  });
});
