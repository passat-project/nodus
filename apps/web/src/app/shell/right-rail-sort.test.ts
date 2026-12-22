import { describe, expect, it } from 'vitest';
import { EMPTY_UNREAD_BUCKETS, type ConversationListItem } from '@nodus/contracts';

import { conversationTitle } from '../../shared/chat/conversations.js';
import { isRightRailConversation, sortRightRailConversations } from './right-rail-sort.js';

const conversation = (id: string, extra?: Partial<ConversationListItem>): ConversationListItem =>
  ({
    id,
    type: 'group',
    title: `Беседа ${id}`,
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
    ...extra,
  }) as unknown as ConversationListItem;

const directWith = (
  id: string,
  peerId: string,
  displayName: string,
  extra?: Partial<ConversationListItem>,
): ConversationListItem =>
  conversation(id, {
    type: 'direct',
    title: null,
    membersPreview: [{ id: peerId, displayName, avatarUrl: null }],
    ...extra,
  });

describe('isRightRailConversation (#1760)', () => {
  it('оставляет только direct, group и общие каналы без проекта (1-в-1 с scope=chats)', () => {
    expect(isRightRailConversation(conversation('d', { type: 'direct' }))).toBe(true);
    expect(isRightRailConversation(conversation('g', { type: 'group' }))).toBe(true);
    expect(
      isRightRailConversation(conversation('ch', { type: 'project_channel', project: null })),
    ).toBe(true);

    expect(isRightRailConversation(conversation('t', { type: 'task' }))).toBe(false);
    expect(isRightRailConversation(conversation('l', { type: 'letter' }))).toBe(false);
    expect(isRightRailConversation(conversation('pc', { type: 'project_chat' }))).toBe(false);
    expect(isRightRailConversation(conversation('pn', { type: 'project_node' }))).toBe(false);
    expect(
      isRightRailConversation(
        conversation('pch', {
          type: 'project_channel',
          project: { id: 'p1', name: 'Проект', code: 'PRJ-1', color: 'blue' },
        }),
      ),
    ).toBe(false);
  });
});

describe('sortRightRailConversations (#1760)', () => {
  it('повторяет порядок ленты «Чаты» с «Избранным» наверху (обычные счётчики идут по дате)', () => {
    const items = sortRightRailConversations(
      [
        directWith('d-important-old', 'u-1', 'Анна Важная Старая', {
          unreadCount: 2,
          unread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
          lastActivityAt: '2026-12-10T10:00:00.000Z',
        }),
        conversation('g-normal-old', {
          title: 'Группа Серая Старая',
          unreadCount: 5,
          unread: { urgent: 0, important: 0, normal: 5, quiet: 0 },
          lastActivityAt: '2026-12-12T10:00:00.000Z',
        }),
        conversation('g-quiet-mid', {
          title: 'Группа Тихая Средняя',
          unreadCount: 1,
          unread: { urgent: 0, important: 0, normal: 0, quiet: 1 },
          lastActivityAt: '2026-12-15T10:00:00.000Z',
        }),
        directWith('d-fresh-read', 'u-2', 'Олег Свежий Прочитанный', {
          lastActivityAt: '2026-12-17T12:00:00.000Z',
        }),
        directWith('d-draft', 'u-3', 'Борис Черновик', {
          draft: {
            text: 'Неотправленный текст',
            revision: 1,
            updatedAt: '2026-12-11T09:00:00.000Z',
          },
          lastActivityAt: '2026-12-08T09:00:00.000Z',
        }),
        directWith('d-snoozed-urgent', 'u-4', 'Егор Отложенный Срочный', {
          snoozed: true,
          unreadCount: 1,
          unread: { urgent: 1, important: 0, normal: 0, quiet: 0 },
          lastActivityAt: '2026-12-16T09:00:00.000Z',
        }),
        directWith('d-urgent', 'u-5', 'Виктор Срочный', {
          unreadCount: 1,
          unread: { urgent: 1, important: 0, normal: 0, quiet: 0 },
          lastActivityAt: '2026-12-01T09:00:00.000Z',
        }),
        directWith('d-pin-old', 'u-6', 'Глеб Закреп Старый', {
          pinned: true,
          lastActivityAt: '2026-12-02T09:00:00.000Z',
        }),
        directWith('d-pin-new', 'u-7', 'Денис Закреп Новый', {
          pinned: true,
          lastActivityAt: '2026-12-09T09:00:00.000Z',
        }),
        directWith('notes', 'me-1', 'Я Сам', {
          lastActivityAt: '2026-11-01T09:00:00.000Z',
        }),
      ],
      'me-1',
    );

    expect(items.map((c) => conversationTitle(c, 'me-1'))).toEqual([
      'Избранное',
      'Денис Закреп Новый',
      'Глеб Закреп Старый',
      'Виктор Срочный',
      'Борис Черновик',
      'Олег Свежий Прочитанный',
      'Егор Отложенный Срочный',
      'Группа Тихая Средняя',
      'Группа Серая Старая',
      'Анна Важная Старая',
    ]);
  });

  it('отфильтровывает задачи, письма и проектные чаты, даже если они попали в переданный массив', () => {
    const items = sortRightRailConversations(
      [
        conversation('task-1', { type: 'task', title: 'Задача 1' }),
        conversation('letter-1', { type: 'letter', title: 'Письмо 1' }),
        conversation('pc-1', { type: 'project_chat', title: 'Общий чат проекта' }),
        conversation('pn-1', { type: 'project_node', title: 'Чат папки' }),
        conversation('pch-1', {
          type: 'project_channel',
          title: 'Канал проекта',
          project: { id: 'p1', name: 'ЖК', code: 'PRJ', color: 'blue' },
        }),
        conversation('news', { type: 'project_channel', title: 'Новости компании', project: null }),
        conversation('grp', { type: 'group', title: 'Общий чат' }),
      ],
      'me-1',
    );

    expect(items.map((c) => c.title)).toEqual(['Новости компании', 'Общий чат']);
  });
});
