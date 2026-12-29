import { QueryClient } from '@tanstack/react-query';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ProjectSpaceSummary,
  type UnreadBuckets,
} from '@nodus/contracts';
import { describe, expect, it } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { adjustSummary, addIncomingUnreadToSummaries } from './read-receipt-summary.js';

const b = (normal: number): UnreadBuckets => ({ ...EMPTY_UNREAD_BUCKETS, normal });

function conv(id: string, overrides: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id,
    type: 'group',
    project: null,
    unreadCount: 0,
    unread: b(0),
    entityClosed: false,
    hidden: false,
    snoozed: false,
    ...overrides,
  } as ConversationListItem;
}

function summary(chats = 0, projects = 0): ChatUnreadSummary {
  return { chats: b(chats), projects: b(projects), total: b(chats + projects) };
}

function spaceSummary(tasks = 0, letters = 0): ProjectSpaceSummary {
  return {
    tasksUnread: b(tasks),
    lettersUnread: b(letters),
    hasLetters: letters > 0,
    membersCount: 0,
    pinned: false,
    muted: false,
  } as ProjectSpaceSummary;
}

function cacheTaskList(client: QueryClient, spaceId: string, row: ConversationListItem): void {
  client.setQueryData(chatKeys.projectConversations(spaceId, 'task'), {
    pages: [{ items: [row], nextCursor: null }],
    pageParams: [null],
  });
}

describe('addIncomingUnreadToSummaries (#2000)', () => {
  it('чат: +1 в chats/total; snoozed не подавляет (#1960), hidden и закрытая тихая не считаются', () => {
    const client = new QueryClient();
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 0));
    const direct = conv('d-1', { type: 'direct' });
    const snoozedDirect = conv('d-snoozed', { type: 'direct', snoozed: true });

    addIncomingUnreadToSummaries(client, direct, 'normal');
    addIncomingUnreadToSummaries(client, snoozedDirect, 'normal');
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(2, 0));

    for (const ignored of [
      conv('d-2', { type: 'direct', hidden: true }),
      conv('t-1', { type: 'task', entityClosed: true }),
    ]) {
      addIncomingUnreadToSummaries(client, ignored, ignored.type === 'task' ? 'quiet' : 'normal');
    }
    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(2, 0));
  });

  it('задача проекта: обновляет сводку пространства проекта', () => {
    const client = new QueryClient();
    const row = conv('t-1', {
      type: 'task',
      project: { id: 'proj-1', name: 'Проект', code: null, color: 'blue' },
      unreadCount: 1,
      unread: b(1),
    });
    cacheTaskList(client, 'proj-1', row);
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 0));
    client.setQueryData(chatKeys.projectSpaceSummary('proj-1'), spaceSummary(0, 2));

    addIncomingUnreadToSummaries(client, row, 'normal');

    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 1));
    expect(client.getQueryData(chatKeys.projectSpaceSummary('proj-1'))).toMatchObject({
      tasksUnread: b(1),
      lettersUnread: b(2),
    });
  });

  it('участник проекта: даже при открытом «Без проекта» дельта не уходит в чужую сводку', () => {
    const client = new QueryClient();
    const row = conv('t-member', {
      type: 'task',
      project: { id: 'proj-member', name: 'Свой', code: null, color: 'blue' },
      unreadCount: 1,
      unread: b(1),
    });
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 0));
    client.setQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID), spaceSummary(3, 0));

    addIncomingUnreadToSummaries(client, row, 'normal');

    expect(client.getQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID))).toMatchObject({
      tasksUnread: b(3),
    });
  });

  it('наблюдатель открытого проекта: дельта уходит в «Без проекта», а не в проект', () => {
    const client = new QueryClient();
    const row = conv('t-2', {
      type: 'task',
      project: { id: 'open-proj', name: 'Открытый', code: null, color: 'sky' },
      unreadCount: 1,
      unread: b(1),
    });
    cacheTaskList(client, NO_PROJECT_SPACE_ID, row);
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 0));
    client.setQueryData(chatKeys.projectSpaceSummary('open-proj'), spaceSummary(5, 0));
    client.setQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID), spaceSummary(1, 0));

    addIncomingUnreadToSummaries(client, row, 'normal');

    expect(client.getQueryData(chatKeys.projectSpaceSummary('open-proj'))).toMatchObject({
      tasksUnread: b(5),
    });
    expect(client.getQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID))).toMatchObject({
      tasksUnread: b(2),
    });
  });
});

describe('adjustSummary — локальная дельта прочтения задач/писем (#2000)', () => {
  it('прочтение задачи проекта вычитает бакеты из сводки пространства', () => {
    const client = new QueryClient();
    const before = conv('t-1', {
      type: 'task',
      project: { id: 'proj-1', name: 'Проект', code: null, color: 'blue' },
      unreadCount: 2,
      unread: b(2),
    });
    cacheTaskList(client, 'proj-1', before);
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 2));
    client.setQueryData(chatKeys.projectSpaceSummary('proj-1'), spaceSummary(2, 0));

    adjustSummary(client, before, b(0), true);

    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 0));
    expect(client.getQueryData(chatKeys.projectSpaceSummary('proj-1'))).toMatchObject({
      tasksUnread: b(0),
    });
  });

  it('закрытая задача: тихие непрочитанные не вычитаются из сводки', () => {
    const client = new QueryClient();
    const before = conv('t-closed', {
      type: 'task',
      entityClosed: true,
      unreadCount: 1,
      unread: { ...EMPTY_UNREAD_BUCKETS, quiet: 1 },
    });
    cacheTaskList(client, NO_PROJECT_SPACE_ID, before);
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 1));
    client.setQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID), spaceSummary(1, 0));

    adjustSummary(client, before, b(0), true);

    expect(client.getQueryData(chatKeys.unreadSummary())).toEqual(summary(0, 1));
    expect(client.getQueryData(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID))).toMatchObject({
      tasksUnread: b(1),
    });
  });
});
