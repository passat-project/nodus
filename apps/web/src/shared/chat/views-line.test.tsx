// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ConversationListItem } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { chatKeys } from './chat-keys.js';
import { ConversationViewsLine } from './views-line.js';

/** Строка просмотров над композером (#102 раунд 2, #1569, #1604): в direct — время
 *  просмотра СВОЕГО последнего сообщения; в групповых — единый список
 *  просмотревших ПОСЛЕДНЕГО обычного сообщения независимо от автора (один «Вы»
 *  скрыт; при нескольких зрителях — «Вы и ещё N», в попапе все с полным именем);
 *  при непустой ленте без квитанции держится невидимый резерв высоты. */
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

const u = (id: string, displayName: string) => ({ id, displayName, avatarUrl: null });

const conv = (type: 'group' | 'direct'): ConversationListItem =>
  ({
    id: 'conv-1',
    type,
    title: null,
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
    visibility: null,
    description: null,
    project: null,
    task: null,
    letter: null,
    membersPreview: [u('me', 'Я'), u('u1', 'Анна Первая'), u('u2', 'Борис Второй')],
    lastMessage: null,
    unreadCount: 0,
    myLastReadSeq: 0,
    pinned: false,
    muted: false,
    snoozed: false,
  }) as ConversationListItem;

const msg = (overrides: Partial<ChatMessage> = {}): ChatMessage => ({
  id: 'm1',
  conversationId: 'conv-1',
  seq: 1,
  clientMessageId: 'client-1',
  author: { id: 'me', displayName: 'Я', avatarUrl: null },
  text: 'текст',
  replyToId: null,
  reply: null,
  threadRootId: null,
  threadRepliesCount: 0,
  reactions: [],
  attachments: [],
  editedAt: null,
  deletedAt: null,
  pinned: false,
  forwardedFrom: null,
  readAt: null,
  readBy: [],
  urgent: false,
  mentionedUserIds: [],
  linkPreview: null,
  createdAt: '2026-09-25T10:00:00Z',
  ...overrides,
});

function viewElement(
  messages: ChatMessage[],
  conversationId = 'conv-1',
  conversation?: ConversationListItem,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <ConversationViewsLine
        conversationId={conversationId}
        conversation={conversation}
        messages={messages}
      />
    </QueryClientProvider>
  );
}

function renderLine(type: 'group' | 'direct', messages: ChatMessage[]) {
  queryClient.setQueryData(chatKeys.conversations(), {
    items: [conv(type)],
    nextCursor: null,
  });
  return render(viewElement(messages));
}

describe('ConversationViewsLine (#102 раунд 2)', () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: { id: 'me', email: 'me@test.nodus', displayName: 'Я', permissions: [] },
    });
  });
  afterEach(() => {
    cleanup();
    queryClient.clear();
  });

  it('группа: просмотрено → «Имя» + «и ещё N» для последнего своего', () => {
    renderLine('group', [
      msg({
        id: 'm0',
        seq: 1,
        readBy: [{ id: 'u1', displayName: 'Анна Первая', avatarUrl: null }],
      }),
      msg({
        id: 'm1',
        seq: 2,
        readBy: [
          { id: 'u1', displayName: 'Анна Первая', avatarUrl: null },
          { id: 'u2', displayName: 'Борис Второй', avatarUrl: null },
        ],
      }),
    ]);
    // Строка — по ПОСЛЕДНЕМУ своему: 2 посмотревших → «и ещё 1»; союз «и» —
    // вне подчёркнутой кнопки (#132 р.2).
    expect(screen.getByText('Просмотрено:')).toBeTruthy();
    expect(screen.getByText('Анна Первая')).toBeTruthy();
    expect(screen.getByText('ещё 1')).toBeTruthy();
    expect(screen.getByText('и', { exact: true })).toBeTruthy();
  });

  it('пачка C: «ещё N» открывает ТОЛЬКО остальных — названный не дублируется', () => {
    renderLine('group', [
      msg({
        id: 'm1',
        seq: 1,
        readBy: [
          { id: 'u1', displayName: 'Анна Первая', avatarUrl: null },
          { id: 'u2', displayName: 'Борис Второй', avatarUrl: null },
          { id: 'u3', displayName: 'Вера Третья', avatarUrl: null },
        ],
      }),
    ]);
    // Названа Анна → «ещё 2» = Борис и Вера; попап «ещё» — БЕЗ Анны.
    const more = screen.getByText('ещё 2');
    fireEvent.click(more);
    // Попап в портале: строки остальных есть, названной Анны — нет.
    expect(screen.getAllByText('Борис Второй').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Вера Третья').length).toBeGreaterThan(0);
    const popup = document.querySelector('[data-slot="views-popup"]');
    expect(popup?.textContent).not.toContain('Анна Первая');
  });

  it('direct: просмотрено → «Просмотрено: {дата}, {время}» без имён', () => {
    // Дата — ДИНАМИЧЕСКАЯ (текущий момент): хардкод «сегодня» был бомбой
    // замедленного действия (тест писался 25.09 и сломался сам собой 27.09);
    // «сейчас» всегда сегодня в локальной зоне — формат строки и проверяем.
    const readAt = new Date().toISOString();
    renderLine('direct', [msg({ readAt })]);
    // Время — в локальной зоне хоста: проверяем формат, не конкретный час.
    expect(screen.getByText(/Просмотрено: (сегодня|Сегодня), \d{2}:\d{2}/u)).toBeTruthy();
  });

  it('не просмотрено / нет своих / удалённое последнее — текста нет; резерв высоты держится всегда (#132)', () => {
    const { rerender, container } = renderLine('group', [msg({ readBy: [] })]);
    expect(screen.queryByText('Просмотрено:')).toBeNull();
    // Квитанции ещё нет — невидимый слот той же геометрии: стена не двигается.
    expect(container.querySelector('[data-slot="views-reserved"]')).not.toBeNull();
    rerender(viewElement([msg({ deletedAt: '2026-09-25T10:00:00Z', readBy: [] })]));
    expect(screen.queryByText('Просмотрено:')).toBeNull();
    expect(container.querySelector('[data-slot="views-reserved"]')).not.toBeNull();
    rerender(viewElement([msg({ author: u('u1', 'Анна') })]));
    expect(screen.queryByText('Просмотрено:')).toBeNull();
    // Своих сообщений нет — резерв всё равно держится: нижний зазор единый,
    // и -bottom-2 ховер-пикера реакций не создаёт люфт прокрутки при pb-0.
    expect(container.querySelector('[data-slot="views-reserved"]')).not.toBeNull();
    // Беседа вне списка — резерв тоже держится.
    rerender(viewElement([msg({ author: u('u1', 'Анна') })], 'unknown-conv'));
    expect(screen.queryByText('Просмотрено:')).toBeNull();
    expect(container.querySelector('[data-slot="views-reserved"]')).not.toBeNull();
    // Пустая лента — резерва нет.
    rerender(viewElement([]));
    expect(container.querySelector('[data-slot="views-reserved"]')).toBeNull();
  });

  it('группа: чужое последнее сообщение показывает свой реальный readBy (не старого своего) и выводит «Вы и ещё N», а попап показывает всех с полными именами (#1569, #1604)', () => {
    useAuthStore.setState({
      user: {
        id: 'me',
        email: 'me@test.nodus',
        displayName: 'Климович Александр Петрович',
        permissions: [],
      },
    });
    renderLine('group', [
      msg({
        id: 'm0',
        seq: 1,
        author: u('me', 'Климович Александр Петрович'),
        readBy: [u('u1', 'Анна Первая'), u('u2', 'Борис Второй'), u('u3', 'Вера Третья')],
      }),
      msg({
        id: 'm1',
        seq: 2,
        author: u('u1', 'Анна Первая'),
        readBy: [u('u2', 'Борис Второй'), u('me', 'Климович Александр Петрович')],
      }),
    ]);
    expect(screen.getByText('Просмотрено:')).toBeTruthy();
    expect(screen.getByText('Вы')).toBeTruthy();
    expect(screen.getByText('ещё 1')).toBeTruthy();

    // Клик по «Вы» и по «ещё 1» открывает попап со всеми просмотревшими.
    fireEvent.click(screen.getByText('Вы'));
    const popupFromYou = document.querySelector('[data-slot="views-popup"]');
    expect(popupFromYou?.textContent).toContain('Борис Второй');
    expect(popupFromYou?.textContent).toContain('Александр Климович');
    expect(popupFromYou?.textContent).not.toContain('Вы');
    fireEvent.keyDown(document, { key: 'Escape' });

    fireEvent.click(screen.getByText('ещё 1'));
    const popupFromMore = document.querySelector('[data-slot="views-popup"]');
    expect(popupFromMore?.textContent).toContain('Борис Второй');
    expect(popupFromMore?.textContent).toContain('Александр Климович');
    expect(popupFromMore?.textContent).not.toContain('Вы');
  });

  it('группа: единственный просмотр только текущим пользователем скрывает плашку «Просмотрено: Вы», держит резерв и закрывает открытый попап (#1604)', () => {
    useAuthStore.setState({
      user: {
        id: 'me',
        email: 'me@test.nodus',
        displayName: 'Климович Александр Петрович',
        permissions: [],
      },
    });
    const meRef = u('me', 'Климович Александр Петрович');
    const { rerender, container } = renderLine('group', [
      msg({
        id: 'm1',
        seq: 1,
        author: u('u1', 'Анна Первая'),
        readBy: [u('u2', 'Борис Второй'), meRef],
      }),
    ]);
    fireEvent.click(screen.getByText('ещё 1'));
    expect(document.querySelector('[data-slot="views-popup"]')).not.toBeNull();

    rerender(
      viewElement([msg({ id: 'm1', seq: 1, author: u('u1', 'Анна Первая'), readBy: [meRef] })]),
    );
    expect(screen.queryByText('Просмотрено:')).toBeNull();
    expect(screen.queryByText('Вы')).toBeNull();
    expect(document.querySelector('[data-slot="views-popup"]')).toBeNull();
    expect(container.querySelector('[data-slot="views-reserved"]')).not.toBeNull();
  });

  it('группа: неписавший сотрудник видит «Просмотрено» последнего чужого сообщения, а при удалённом последнем плашка скрыта (#1569)', () => {
    const { rerender } = renderLine('group', [
      msg({ id: 'm1', seq: 1, author: u('u1', 'Анна Первая'), readBy: [u('u2', 'Борис Второй')] }),
    ]);
    expect(screen.getByText('Просмотрено:')).toBeTruthy();
    expect(screen.getByText('Борис Второй')).toBeTruthy();
    rerender(
      viewElement([
        msg({ id: 'm0', seq: 1, readBy: [u('u1', 'Анна Первая')] }),
        msg({
          id: 'm1',
          seq: 2,
          author: u('u1', 'Анна Первая'),
          deletedAt: '2026-09-25T10:10:00Z',
        }),
      ]),
    );
    expect(screen.queryByText('Просмотрено:')).toBeNull();
  });

  it('системные логи не перехватывают последнее обычное сообщение (#1516, #1569)', () => {
    renderLine('group', [
      msg({ id: 'm0', seq: 1, readBy: [u('u1', 'Анна Первая')] }),
      msg({ id: 'sys-mine', seq: 2, kind: 'system', author: u('me', 'Я'), readBy: [] }),
      msg({ id: 'sys-u1', seq: 3, kind: 'task_transition', author: u('u1', 'Анна Первая') }),
    ]);
    expect(screen.getByText('Просмотрено:')).toBeTruthy();
    expect(screen.getByText('Анна Первая')).toBeTruthy();
  });

  it('direct: под чужим ответом собеседника и в «Заметках» метка скрыта (#1516)', () => {
    const readAt = new Date().toISOString();
    const { rerender } = renderLine('direct', [
      msg({ id: 'm1', seq: 1, readAt }),
      msg({
        id: 'm2',
        seq: 2,
        author: { id: 'u1', displayName: 'Анна Первая', avatarUrl: null },
      }),
    ]);
    expect(screen.queryByText(/Просмотрено:/)).toBeNull();

    // «Заметки» с собой (membersPreview = только я, membersCount = 1) — без метки.
    const notesConv = {
      ...conv('direct'),
      membersPreview: [{ id: 'me', displayName: 'Я', avatarUrl: null }],
      membersCount: 1,
    } as ConversationListItem;
    rerender(viewElement([msg({ id: 'm1', seq: 1, readAt })], 'conv-1', notesConv));
    expect(screen.queryByText(/Просмотрено:/)).toBeNull();
  });

  it('беседа, переданная пропом (вне топ-50 списка), отображает «Просмотрено» (#1516)', () => {
    render(
      viewElement(
        [
          msg({
            id: 'm1',
            conversationId: 'conv-task',
            seq: 1,
            readBy: [u('u1', 'Анна Первая')],
          }),
        ],
        'conv-task',
        { ...conv('group'), id: 'conv-task' },
      ),
    );
    expect(screen.getByText('Просмотрено:')).toBeTruthy();
    expect(screen.getByText('Анна Первая')).toBeTruthy();
  });
});
