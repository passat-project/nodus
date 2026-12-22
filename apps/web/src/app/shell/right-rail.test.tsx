// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { TooltipProvider } from '@nodus/ui/components/tooltip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  ui,
  type ConversationListItem,
  type Paginated,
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

import { useAuthStore } from '../../shared/auth-store.js';
import { chatKeys } from '../../shared/chat/chat-keys.js';
import { usePresenceStore } from '../../shared/socket/presence-store.js';
import { RightRail } from './right-rail.js';

/**
 * Служебная полоса после #1021, #1511 и #1760: единая выборка `scope=chats`
 * с порядком ленты «Чаты» и жёстко закреплённым «Избранным» наверху.
 */

const conversation = (): ConversationListItem =>
  ({
    id: 'c1',
    type: 'group',
    title: 'Рабочая беседа',
    draft: null,
    unreadCount: 0,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    snoozed: false,
    myLastReadSeq: 1,
    lastMessage: null,
    lastActivityAt: null,
    pinned: false,
    readOnly: false,
    project: null,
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

beforeEach(() => {
  mockState.navigate.mockReset();
  mockState.api.mockReset();
  mockState.api.mockImplementation(async (path: string) => {
    if (path.startsWith('/chat/conversations')) return { items: [], nextCursor: null };
    return undefined;
  });
  mockState.cards = undefined;
  usePresenceStore.getState().reset();
});

afterEach(() => {
  cleanup();
  usePresenceStore.getState().reset();
});

function renderRail(items: ConversationListItem[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData<InfiniteData<Paginated<ConversationListItem>>>(chatKeys.scoped('chats'), {
    pages: [{ items, nextCursor: null }],
    pageParams: [null],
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

describe('RightRail — экспресс-мессенджер (#1021, #1511, #1760)', () => {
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

  it('исключает задачи, письма и проектные чаты, оставляя общие каналы без проекта (#1760)', () => {
    renderRail([
      conversation(),
      { ...conversation(), id: 't1', type: 'task', title: 'Чат задачи' },
      { ...conversation(), id: 'l1', type: 'letter', title: 'Чат письма' },
      { ...conversation(), id: 'pc1', type: 'project_chat', title: 'Общий чат проекта' },
      { ...conversation(), id: 'pn1', type: 'project_node', title: 'Чат папки' },
      {
        ...conversation(),
        id: 'pch1',
        type: 'project_channel',
        title: 'Канал проекта',
        project: { id: 'p1', name: 'ЖК', code: 'PRJ', color: 'blue' },
      },
      {
        ...conversation(),
        id: 'news',
        type: 'project_channel',
        title: 'Новости компании',
        project: null,
      },
    ]);
    expect(screen.getByTitle('Рабочая беседа')).toBeTruthy();
    expect(screen.getByTitle('Новости компании')).toBeTruthy();
    expect(screen.queryByTitle('Чат задачи')).toBeNull();
    expect(screen.queryByTitle('Чат письма')).toBeNull();
    expect(screen.queryByTitle('Общий чат проекта')).toBeNull();
    expect(screen.queryByTitle('Чат папки')).toBeNull();
    expect(screen.queryByTitle('Канал проекта')).toBeNull();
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

  it('порядок совпадает с «Чатами» (+ Избранное сверху), онлайн не меняет сортировку (#1760)', () => {
    usePresenceStore.getState().setStatus('u-old-on', 'online');
    const oldOnline = directWith('d-old-on', 'u-old-on', 'Борис Онлайн Старый', {
      lastActivityAt: '2026-12-10T10:00:00.000Z',
    });
    const freshOffline = directWith('d-fresh-off', 'u-fresh-off', 'Олег Офлайн Свежий', {
      lastActivityAt: '2026-12-17T12:00:00.000Z',
    });
    const groupNormalOld = {
      ...conversation(),
      id: 'g1',
      title: 'Общий компании',
      unreadCount: 5,
      unread: { urgent: 0, important: 0, normal: 5, quiet: 0 },
      lastActivityAt: '2026-12-11T10:00:00.000Z',
    };
    const draftChat = directWith('d-draft', 'u-draft', 'Анна Черновик', {
      draft: { text: 'черновик', revision: 1, updatedAt: '2026-12-09T10:00:00.000Z' },
      lastActivityAt: '2026-12-01T10:00:00.000Z',
    });
    const urgentDirect = directWith('d2', 'peer-2', 'Директор', {
      unreadCount: 1,
      unread: { urgent: 1, important: 0, normal: 0, quiet: 0 },
      lastActivityAt: '2026-12-02T10:00:00.000Z',
    });
    const pinnedGroup = {
      ...conversation(),
      id: 'g-pin',
      title: 'Закреплённая',
      pinned: true,
      lastActivityAt: '2026-12-03T10:00:00.000Z',
    };
    const notes = {
      ...conversation(),
      id: 'notes-1',
      type: 'direct' as const,
      title: null,
      membersPreview: [{ id: 'me-1', displayName: 'Я Сам', avatarUrl: null }],
      lastActivityAt: '2026-11-01T10:00:00.000Z',
    };
    const { container } = renderRail([
      oldOnline,
      freshOffline,
      groupNormalOld,
      draftChat,
      urgentDirect,
      pinnedGroup,
      notes,
    ]);

    const normalBadge = screen.getByText('5');
    expect(normalBadge.className).not.toContain('bg-danger');
    // Срочное в правой панели — вращающийся градиентный ободок без числового счётчика.
    expect(container.querySelector('[data-slot="urgent-avatar-ring"]')).toBeTruthy();
    expect(screen.queryByText('1')).toBeNull();
    // Порядок: Избранное → закреплённые → срочные → черновики → остальные по дате (независимо от online и серых счётчиков).
    const titles = [...container.querySelectorAll('button')].map((b) => b.getAttribute('title'));
    expect(titles).toEqual([
      ui.chat.notes,
      'Закреплённая',
      'Директор',
      'Анна Черновик',
      'Олег Офлайн Свежий',
      'Общий компании',
      'Борис Онлайн Старый',
    ]);
  });

  it('при пустом кэше запрашивает только scope=chats и не запрашивает справочник сотрудников (#1760)', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    useAuthStore.setState({
      status: 'authenticated',
      accessToken: 'test',
      user: { id: 'me-1', email: 'me@nodus.by', displayName: 'Я Сам', permissions: [] },
    });
    render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <RightRail />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await vi.waitFor(() => {
      expect(mockState.api).toHaveBeenCalledWith('/chat/conversations?scope=chats');
    });
    expect(mockState.api).not.toHaveBeenCalledWith(expect.stringContaining('/directory/users'));
  });

  it('клик по беседе открывает карточку мессенджера (#1760)', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const { container } = renderRail([{ ...conversation(), id, title: 'Рабочий чат' }]);
    fireEvent.click(container.querySelector('button')!);
    expect(mockState.navigate).toHaveBeenCalledTimes(1);
    const navCall = mockState.navigate.mock.calls[0]?.[0] as {
      search: (prev: Record<string, unknown>) => Record<string, unknown>;
    };
    expect(navCall.search({})).toMatchObject({ cards: `messenger:${id}` });
  });

  it('при отключённом модуле chat (I10) полоса скрыта и запросы не выполняются', () => {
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
});
