// @vitest-environment jsdom
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import {
  NO_PROJECT_SPACE_ID,
  type ChatUnreadSummary,
  type ConversationListItem,
  type ReadConversationResult,
  type UnreadBuckets,
} from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { chatKeys } from './chat-keys.js';
import { applyOwnReadEvent, applyReadReceipt } from './read-receipt-cache.js';
import { pushProjectMessageSent } from '../socket/socket-invalidation-chat-meta.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';

const b = (normal: number): UnreadBuckets => ({ urgent: 0, important: 0, normal, quiet: 0 });
const summary = (chats = 0, projects = 0): ChatUnreadSummary => ({
  chats: b(chats),
  projects: b(projects),
  total: b(chats + projects),
});
const receipt = (unreadCount: number, upToSeq: number, lastSeq = 20): ReadConversationResult => ({
  upToSeq,
  lastSeq,
  unreadCount,
  unread: b(unreadCount),
});

/** Создаёт минимальную строку беседы для тестов кэша пространств проектов. */
function makeRow(extra: Partial<ConversationListItem> = {}): ConversationListItem {
  return {
    id: CONV,
    type: 'project_node',
    project: null,
    unreadCount: 8,
    unread: b(8),
    myLastReadSeq: 10,
    snoozed: false,
    lastMessage: { seq: 20 },
    ...extra,
  } as ConversationListItem;
}

describe('read-receipt-cache — синхронизация пространств проектов и папок (#1510, #1511)', () => {
  it('патчит обёртку byProjectNode ({ conversation, node }) и обновляет Ленту/папки при прочтении', async () => {
    const client = new QueryClient();
    const projId = '00000000-0000-4000-8000-000000000088';
    const nodeId = '00000000-0000-4000-8000-000000000099';
    client.setQueryData(chatKeys.byProjectNode(projId, nodeId), {
      conversation: makeRow({
        type: 'project_node',
        project: { id: projId, name: 'ЖК', code: null, color: 'blue' },
      }),
      node: { id: nodeId, name: 'АР' },
    });
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 8));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, receipt(0, 20));
    const updated = client.getQueryData<{
      conversation: ConversationListItem;
      node: { id: string };
    }>(chatKeys.byProjectNode(projId, nodeId));
    expect(updated?.node.id).toBe(nodeId);
    expect(updated?.conversation).toMatchObject({ unreadCount: 0, myLastReadSeq: 20 });
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectNodesSummary(projId) }),
    );
  });

  it('фолбэк при прочтении карточки из Ленты (нет в кэше списков) точечно обновляет только затронутый проект', async () => {
    const client = new QueryClient();
    const projId = '00000000-0000-4000-8000-0000000000aa';
    const otherProjId = '00000000-0000-4000-8000-0000000000bb';
    client.setQueryData(chatKeys.projectFeed(projId), {
      pages: [{ items: [{ id: 'card-1', conversationId: CONV }], nextCursor: null }],
      pageParams: [null],
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectSpaceSummary(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectNodesSummary(projId) }),
    );
    expect(invalidate).not.toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(otherProjId) }),
    );
  });

  it('applyOwnReadEvent с другого устройства тоже точечно обновляет projectFeed затронутого проекта', () => {
    const client = new QueryClient();
    const projId = '00000000-0000-4000-8000-0000000000cc';
    client.setQueryData(chatKeys.projectFeed(projId), {
      pages: [{ items: [{ id: 'card-2', conversationId: CONV }], nextCursor: null }],
      pageParams: [null],
    });
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    applyOwnReadEvent(client, { conversationId: CONV, upToSeq: 20, unreadCount: 0, unread: b(0) });
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(projId) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectSpaceSummary(projId) }),
    );
  });

  it('сторонний наблюдатель открытого проекта в «Без проекта»: прочтение обновляет no-project, несмотря на item.project.id', async () => {
    const client = new QueryClient();
    const openProjId = '00000000-0000-4000-8000-0000000000dd';
    const taskRow = makeRow({
      type: 'task',
      project: { id: openProjId, name: 'Открытый', code: 'ОП', color: 'sky' },
    });
    client.setQueryData(chatKeys.projectConversations(NO_PROJECT_SPACE_ID, 'task'), {
      pages: [{ items: [taskRow], nextCursor: null }],
      pageParams: [null],
    });
    client.setQueryData(chatKeys.unreadSummary(), summary(0, 8));
    const invalidate = vi.spyOn(client, 'invalidateQueries');

    await applyReadReceipt(client, CONV, receipt(0, 20));
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID) }),
    );
    expect(invalidate).toHaveBeenCalledWith(
      expect.objectContaining({ queryKey: chatKeys.projectFeed(NO_PROJECT_SPACE_ID) }),
    );
  });

  it('pushProjectMessageSent обновляет Ленту/сводку «Без проекта» (некэшированная задача) и конфиденциальной задачи проекта', () => {
    const client = new QueryClient();
    const projId = '00000000-0000-4000-8000-0000000000ee';
    client.setQueryData(chatKeys.projectFeed(NO_PROJECT_SPACE_ID), {
      pages: [{ items: [], nextCursor: null }],
      pageParams: [null],
    });
    const pushed: string[] = [];
    const batcher = { push: (key: readonly unknown[]) => pushed.push(JSON.stringify(key)) };

    // Некэшированная внепроектная задача при открытом «Без проекта».
    pushProjectMessageSent(batcher as never, client, 'conv-new', undefined);
    expect(pushed).toContain(JSON.stringify(chatKeys.projectFeed(NO_PROJECT_SPACE_ID)));
    expect(pushed).toContain(JSON.stringify(chatKeys.projectSpaceSummary(NO_PROJECT_SPACE_ID)));
    expect(pushed).toContain(
      JSON.stringify(chatKeys.projectConversationsPrefix(NO_PROJECT_SPACE_ID)),
    );

    // Конфиденциальная задача внутри своего проекта (нет chat.project_activity).
    pushed.length = 0;
    const confTask = makeRow({
      id: 'conv-conf',
      type: 'task',
      project: { id: projId, name: 'Свой', code: 'СВ', color: 'blue' },
    });
    pushProjectMessageSent(batcher as never, client, 'conv-conf', confTask);
    expect(pushed).toContain(JSON.stringify(chatKeys.projectFeed(projId)));
    expect(pushed).toContain(JSON.stringify(chatKeys.projectSpaceSummary(projId)));
    expect(pushed).toContain(JSON.stringify(chatKeys.projectConversationsPrefix(projId)));

    // Некэшированная конфиденциальная задача/письмо при открытом (активном) реальном проекте.
    pushed.length = 0;
    const activeProjId = '00000000-0000-4000-8000-0000000000f1';
    const inactiveProjId = '00000000-0000-4000-8000-0000000000f2';
    client.setQueryData(chatKeys.projectSpaceSummary(activeProjId), {});
    client.setQueryData(chatKeys.projectSpaceSummary(inactiveProjId), {});
    const observer = new QueryObserver(client, {
      queryKey: chatKeys.projectSpaceSummary(activeProjId),
      queryFn: () => Promise.resolve({}),
    });
    const unsub = observer.subscribe(() => undefined);
    pushProjectMessageSent(batcher as never, client, 'conv-conf-new', undefined);
    unsub();
    expect(pushed).toContain(JSON.stringify(chatKeys.projectFeed(activeProjId)));
    expect(pushed).toContain(JSON.stringify(chatKeys.projectSpaceSummary(activeProjId)));
    expect(pushed).toContain(JSON.stringify(chatKeys.projectConversationsPrefix(activeProjId)));
    expect(pushed).not.toContain(JSON.stringify(chatKeys.projectFeed(inactiveProjId)));
  });
});
