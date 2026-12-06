import { CHAT_EVENTS } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  CHAT_EMBED_DEBOUNCE_MS,
  CHAT_EMBED_EDIT_DEBOUNCE_MS,
} from './chunks/search-embed.queue.js';
import { SearchIndexRunner } from './search-index.handlers.js';
import { SearchIndexService } from './search-index.service.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const MSG_ID = '22222222-2222-4222-8222-222222222222';
const ROOT_ID = '33333333-3333-4333-8333-333333333333';
const FILE_ID = '44444444-4444-4444-8444-444444444444';

describe('SearchIndexService + SearchIndexRunner: события чата и debounce эпизодов (#1269)', () => {
  /** Создаёт связку `SearchIndexService` + `SearchIndexRunner` с моками провайдера, очереди и чанков. */
  function setup() {
    const repo = {
      apply: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      removeBySpace: vi.fn(async () => undefined),
    };
    const msgProvider = {
      searchSourceType: 'message' as const,
      load: vi.fn(async () => []),
      scan: vi.fn(async () => ({ rows: [], next: null })),
      loadByLetter: vi.fn(async () => []),
      loadByTask: vi.fn(async () => []),
    };
    const registry = {
      get: vi.fn((t: string) => (t === 'message' ? msgProvider : undefined)),
      all: vi.fn(() => [msgProvider]),
    };
    const chunksRepo = {
      deleteBySource: vi.fn(async () => 1),
      deleteBySources: vi.fn(async () => 1),
      deleteMessageTextByMessageIds: vi.fn(async () => 1),
      deleteByConversation: vi.fn(async () => 1),
      deleteStaleAttachmentChunks: vi.fn(async () => 0),
      deleteByFileIds: vi.fn(async () => 0),
      deleteBySpace: vi.fn(async () => 0),
    };
    const embedQueue = {
      enqueueSource: vi.fn(async () => true),
      enqueueChatEpisode: vi.fn(async () => true),
      enqueueChatConversationBackfill: vi.fn(async () => true),
    };
    const chatReader = {
      resolveMessageTargets: vi.fn(async () => ({
        conversationId: CONV_ID,
        threadRootId: null as string | null,
        hasThreadReplies: false,
        confidential: false,
      })),
    };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const service = new SearchIndexService(
      repo as never,
      registry as never,
      logger as never,
      chunksRepo as never,
      embedQueue as never,
      chatReader as never,
    );
    const runner = new SearchIndexRunner(service);
    return { service, runner, msgProvider, chunksRepo, embedQueue, chatReader };
  }

  it('MESSAGE_SENT ставит эпизод хвоста беседы с debounce 2 мин и немедленно индексирует вложение', async () => {
    const { runner, msgProvider, embedQueue } = setup();
    msgProvider.load.mockResolvedValueOnce([
      {
        type: 'message',
        id: MSG_ID,
        title: '',
        body: 'Смета по корпусу 3',
        keywords: '',
        projectId: null,
        conversationId: CONV_ID,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        attachmentFileIds: [FILE_ID],
        confidential: false,
        registered: true,
        aclKind: 'conversation',
        payload: { conversationId: CONV_ID, seq: 1, threadRootId: null },
        sourceCreatedAt: new Date(),
        sourceUpdatedAt: new Date(),
      } as never,
    ]);

    await runner.run({
      id: 'e1',
      type: CHAT_EVENTS.MESSAGE_SENT,
      payload: { messageId: MSG_ID, conversationId: CONV_ID, threadRootId: null },
      occurredAt: new Date().toISOString(),
    } as never);

    expect(embedQueue.enqueueSource).toHaveBeenCalledWith('message', MSG_ID, 1);
    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: null,
      delayMs: CHAT_EMBED_DEBOUNCE_MS,
    });
  });

  it('MESSAGE_DELETED синхронно удаляет чанки по cluster_message_ids и ставит пересборку окна и треда корня с 5 с', async () => {
    const { runner, msgProvider, chunksRepo, embedQueue, chatReader } = setup();
    msgProvider.load.mockResolvedValueOnce([
      { type: 'message', id: ROOT_ID, deleted: true, sourceUpdatedAt: new Date() } as never,
    ]);
    chatReader.resolveMessageTargets.mockResolvedValueOnce({
      conversationId: CONV_ID,
      threadRootId: null,
      hasThreadReplies: true,
      confidential: false,
    });

    await runner.run({
      id: 'e2',
      type: CHAT_EVENTS.MESSAGE_DELETED,
      payload: { messageId: ROOT_ID, conversationId: CONV_ID, obliterated: false },
      occurredAt: new Date().toISOString(),
    } as never);

    expect(chunksRepo.deleteMessageTextByMessageIds).toHaveBeenCalledWith([ROOT_ID]);
    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: null,
      pivotMessageId: ROOT_ID,
      delayMs: CHAT_EMBED_EDIT_DEBOUNCE_MS,
    });
    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: ROOT_ID,
      pivotMessageId: ROOT_ID,
      delayMs: CHAT_EMBED_EDIT_DEBOUNCE_MS,
    });
  });

  it('ADR-0050: конфиденциальное сообщение сносит чанки беседы и не ставит задачу эпизода', async () => {
    const { runner, msgProvider, chunksRepo, embedQueue } = setup();
    msgProvider.load.mockResolvedValueOnce([
      {
        type: 'message',
        id: MSG_ID,
        title: '',
        body: 'Секретно',
        keywords: '',
        projectId: null,
        conversationId: CONV_ID,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        attachmentFileIds: [],
        confidential: true,
        registered: true,
        aclKind: 'conversation',
        payload: { conversationId: CONV_ID, seq: 1 },
        sourceCreatedAt: new Date(),
        sourceUpdatedAt: new Date(),
      } as never,
    ]);

    await runner.run({
      id: 'e3',
      type: CHAT_EVENTS.MESSAGE_EDITED,
      payload: { messageId: MSG_ID, conversationId: CONV_ID },
      occurredAt: new Date().toISOString(),
    } as never);

    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
    expect(embedQueue.enqueueChatEpisode).not.toHaveBeenCalled();
  });

  it('MESSAGE_EDITED синхронно сносит доправочный текстовый чанк и ставит пересборку с 5 с', async () => {
    const { runner, msgProvider, chunksRepo, embedQueue } = setup();
    msgProvider.load.mockResolvedValueOnce([
      {
        type: 'message',
        id: MSG_ID,
        title: '',
        body: 'Исправленный текст без лишнего',
        keywords: '',
        projectId: null,
        conversationId: CONV_ID,
        counterpartyId: null,
        authorId: null,
        participantIds: [],
        attachmentFileIds: [],
        confidential: false,
        registered: true,
        aclKind: 'conversation',
        payload: { conversationId: CONV_ID, seq: 2, threadRootId: null },
        sourceCreatedAt: new Date(),
        sourceUpdatedAt: new Date(),
      } as never,
    ]);

    await runner.run({
      id: 'e4',
      type: CHAT_EVENTS.MESSAGE_EDITED,
      payload: { messageId: MSG_ID, conversationId: CONV_ID },
      occurredAt: new Date().toISOString(),
    } as never);

    expect(chunksRepo.deleteMessageTextByMessageIds).toHaveBeenCalledWith([MSG_ID]);
    expect(embedQueue.enqueueChatEpisode).toHaveBeenCalledWith({
      conversationId: CONV_ID,
      threadRootId: null,
      pivotMessageId: MSG_ID,
      delayMs: CHAT_EMBED_EDIT_DEBOUNCE_MS,
    });
  });
});
