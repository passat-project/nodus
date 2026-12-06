import { describe, expect, it, vi } from 'vitest';

import type {
  ChatEpisodeMessage,
  ChatEpisodeReader,
  ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import { ChatEpisodeEmbedService } from './chat-episode-embed.service.js';
import { preflightChatEpisodeDocs } from './chat-episode-preflight.js';
import {
  SearchChunkProjectionLagError,
  SearchChunksRepository,
} from './search-chunks.repository.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const ROOT_ID = '00000000-0000-4000-8000-000000000010';
const MSG_1 = '00000000-0000-4000-8000-000000000001';
const MSG_2 = '00000000-0000-4000-8000-000000000002';
const MSG_3 = '00000000-0000-4000-8000-000000000003';

/** Создаёт тестовое сообщение для проверок pre-flight и полноты бэкфилла тредов (#1278). */
function makeMessage(id: string, seq: number, text: string, minute = 0): ChatEpisodeMessage {
  const createdAt = new Date(Date.UTC(2026, 11, 6, 10, minute, 0));
  return {
    id,
    conversationId: CONV_ID,
    seq,
    threadRootId: ROOT_ID,
    authorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    authorName: 'Иванов И.',
    primaryText: text,
    attachmentNames: [],
    createdAt,
    updatedAt: createdAt,
  };
}

/** Создаёт снимок треда для проверок `processConversationBackfill`. */
function makeThreadSnapshot(messages: ChatEpisodeMessage[]): ChatEpisodeScopeSnapshot {
  return {
    conversationId: CONV_ID,
    threadRootId: ROOT_ID,
    conversationType: 'group',
    conversationLabel: 'Чат ГИП',
    confidential: false,
    deleted: false,
    threadRootMessage: null,
    messages,
    coveredMessageIds: messages.map((m) => m.id),
  };
}

describe('SearchChunksRepository.findDocIndexStatus и preflightChatEpisodeDocs (#1278)', () => {
  it('findDocIndexStatus разделяет ready/confidential, дедупит sourceIds и пропускает пустой ввод', async () => {
    const $queryRaw = vi.fn(async () => [
      { source_id: MSG_1, confidential: false },
      { source_id: MSG_2, confidential: true },
    ]);
    const repo = new SearchChunksRepository({ $queryRaw } as never);

    const empty = await repo.findDocIndexStatus('message', []);
    expect(empty.ready.size).toBe(0);
    expect(empty.confidential.size).toBe(0);
    expect($queryRaw).not.toHaveBeenCalled();

    const status = await repo.findDocIndexStatus('message', [MSG_1, MSG_2, MSG_3, MSG_1]);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect([...status.ready]).toEqual([MSG_1]);
    expect([...status.confidential]).toEqual([MSG_2]);
  });

  it('preflightChatEpisodeDocs ловит confidential даже на не-якорном сообщении в clusterMessageIds (ADR-0050)', async () => {
    const findDocIndexStatus = vi.fn(async () => ({
      ready: new Set([MSG_1]),
      confidential: new Set([MSG_2]),
    }));
    const res = await preflightChatEpisodeDocs(
      { findDocIndexStatus } as unknown as SearchChunksRepository,
      [
        {
          sourceType: 'message',
          sourceId: MSG_1,
          fileId: null,
          chunkIndex: 0,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[Чат]',
          content: 'Текст',
          embeddingInput: '[Чат]\nТекст',
          contentSha256: 'a'.repeat(64),
          clusterMessageIds: [MSG_1, MSG_2],
        },
      ],
    );
    expect(res).toEqual({ confidential: true });
    expect(findDocIndexStatus).toHaveBeenCalledWith('message', [MSG_1, MSG_1, MSG_2]);
  });

  it('processConversationBackfill НЕ ставит markChatBackfillCompleted и бросает ретрай при hasMore: true в треде', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Первое сообщение треда по согласованию электрики и автоматики корпуса А',
      0,
    );
    const m2 = makeMessage(
      MSG_2,
      2,
      'Второе сообщение треда по согласованию графика поставок оборудования',
      15,
    );
    const m3 = makeMessage(
      MSG_3,
      3,
      'Новое сообщение треда, прилетевшее во время GPU при прогоне бэкфилла',
      16,
    );
    const markChatBackfillCompleted = vi.fn(async () => undefined);
    const chunksRepo = {
      findMainFeedTextSignatures: vi.fn(async () => []),
      findMainFeedTextChunkKeysPage: vi.fn(async () => []),
      findThreadTextSignatures: vi.fn(async () => []),
      findExistingThreadRootIdsByConversation: vi.fn(async () => []),
      findDocIndexStatus: vi.fn(async (_t: string, ids: string[]) => ({
        ready: new Set(ids),
        confidential: new Set<string>(),
      })),
      syncSourceChunks: vi.fn(async () => ({ inserted: 1, skippedConfidential: 0 })),
      deleteByConversation: vi.fn(async () => 0),
      deleteMessageTextByMessageIds: vi.fn(async () => 0),
      markChatBackfillCompleted,
    };
    const embeddings = {
      isAvailable: vi.fn(() => true),
      modelName: vi.fn(() => 'Qwen3-Embedding-4B-Q4_K_M'),
      embedDocuments: vi.fn(async (texts: readonly string[]) =>
        texts.map(() => new Array<number>(1024).fill(0.01)),
      ),
    };
    const loadThreadScope = vi
      .fn<ChatEpisodeReader['loadThreadScope']>()
      .mockResolvedValueOnce(makeThreadSnapshot([m1, m2]))
      .mockResolvedValueOnce(makeThreadSnapshot([m1, m2, m3]));
    const chatReader: ChatEpisodeReader = {
      resolveMessageTargets: vi.fn(async () => null),
      loadConversationMeta: vi.fn(async () => ({
        type: 'group' as const,
        label: 'Чат ГИП',
        confidential: false,
        deleted: false,
      })),
      loadThreadScope,
      loadMainWindowScope: vi.fn(async () => makeThreadSnapshot([])),
      loadMainMessagesByIds: vi.fn(async () => []),
      loadMainFeedBatch: vi.fn(async () => ({
        conversationId: CONV_ID,
        conversationType: 'group' as const,
        conversationLabel: 'Чат ГИП',
        confidential: false,
        deleted: false,
        messages: [],
        nextAfterSeq: null,
      })),
      listThreadRootIds: vi.fn(async () => [ROOT_ID]),
    };

    const service = new ChatEpisodeEmbedService(
      chunksRepo as never,
      embeddings as never,
      { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() } as never,
      chatReader,
    );

    await expect(service.processConversationBackfill(CONV_ID)).rejects.toThrow(
      SearchChunkProjectionLagError,
    );
    expect(markChatBackfillCompleted).not.toHaveBeenCalled();
  });
});
