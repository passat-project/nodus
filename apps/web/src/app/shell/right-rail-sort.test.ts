import { describe, expect, it } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  type ConversationListItem,
  type UserListItem,
} from '@nodus/contracts';

import { buildRightRailEntries, entryPresenceStatus, railEntryTitle } from './right-rail-sort.js';

const conversation = (id: string, extra?: Partial<ConversationListItem>): ConversationListItem =>
  ({
    id,
    type: 'group',
    title: `Беседа ${id}`,
    unreadCount: 0,
    unread: { ...EMPTY_UNREAD_BUCKETS },
    snoozed: false,
    myLastReadSeq: 1,
    lastMessage: null,
    lastActivityAt: null,
    pinned: false,
    readOnly: false,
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

const activeUser = (
  id: string,
  displayName: string,
  status: UserListItem['status'] = 'active',
): UserListItem => ({
  id,
  displayName,
  status,
  avatarUrl: null,
  positionName: null,
  departmentName: null,
  email: `${id}@nodus.by`,
  managerId: null,
  departmentId: null,
  positionId: null,
});

describe('buildRightRailEntries (#1511, #1657)', () => {
  it('в состоянии покоя сортирует по присутствию (online → away → остальные), а выше держит приоритет уведомлений', () => {
    const statuses = {
      'u-on-old': 'online' as const,
      'u-on-new': 'online' as const,
      'u-away': 'away' as const,
    };

    const entries = buildRightRailEntries(
      [
        directWith('d-off', 'u-off', 'Олег Офлайнов', {
          lastActivityAt: '2026-12-17T12:00:00.000Z',
        }),
        conversation('g-recent', {
          title: 'Общий чат',
          lastActivityAt: '2026-12-17T11:30:00.000Z',
        }),
        directWith('d-away', 'u-away', 'Анна Отойдённая', {
          lastActivityAt: '2026-12-17T11:00:00.000Z',
        }),
        directWith('d-on-old', 'u-on-old', 'Борис Старый', {
          lastActivityAt: '2026-12-15T09:00:00.000Z',
        }),
        directWith('d-on-new', 'u-on-new', 'Виктор Свежий', {
          lastActivityAt: '2026-12-16T09:00:00.000Z',
        }),
        directWith('d-unread', 'u-unread', 'Глеб Непрочитанный', {
          unreadCount: 1,
          unread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
          lastActivityAt: '2026-12-14T09:00:00.000Z',
        }),
        directWith('d-snoozed', 'u-snoozed', 'Егор Беззвучный', {
          snoozed: true,
          unreadCount: 2,
          unread: { urgent: 0, important: 2, normal: 0, quiet: 0 },
          lastActivityAt: '2026-12-17T13:00:00.000Z',
        }),
        directWith('d-pin', 'u-pin', 'Денис Закреплённый', {
          pinned: true,
          lastActivityAt: '2026-12-10T09:00:00.000Z',
        }),
      ],
      [],
      'me-1',
      statuses,
    );

    expect(entries.map((entry) => railEntryTitle(entry, 'me-1'))).toEqual([
      'Денис Закреплённый',
      'Глеб Непрочитанный',
      'Виктор Свежий',
      'Борис Старый',
      'Анна Отойдённая',
      'Егор Беззвучный',
      'Олег Офлайнов',
      'Общий чат',
    ]);
  });

  it('добавляет активных коллег online/away без переписки по алфавиту и фильтрует дубли/офлайн/уволенных/себя', () => {
    const statuses = {
      'me-1': 'online' as const,
      'u-dm': 'online' as const,
      'u-new-on-2': 'online' as const,
      'u-new-on-1': 'online' as const,
      'u-new-away': 'away' as const,
      'u-deact': 'online' as const,
    };

    const entries = buildRightRailEntries(
      [
        directWith('d-dm', 'u-dm', 'Яков Диалоговый', {
          lastActivityAt: '2026-12-17T10:00:00.000Z',
        }),
      ],
      [
        activeUser('me-1', 'Я Сам'),
        activeUser('u-dm', 'Яков Диалоговый Петрович'),
        activeUser('u-new-on-2', 'Роман Беседа'),
        activeUser('u-new-on-1', 'Алексей Активный Иванович'),
        activeUser('u-new-away', 'Дарья Отошедшая'),
        activeUser('u-new-off', 'Захар Незаходивший'),
        activeUser('u-deact', 'Уволенный Сотрудник', 'deactivated'),
      ],
      'me-1',
      statuses,
    );

    expect(entries.map((entry) => railEntryTitle(entry, 'me-1'))).toEqual([
      'Яков Диалоговый',
      'Алексей Активный',
      'Роман Беседа',
      'Дарья Отошедшая',
    ]);
    expect(entryPresenceStatus(entries[1]!, statuses)).toBe('online');
    expect(entryPresenceStatus(entries[3]!, statuses)).toBe('away');
  });
});
