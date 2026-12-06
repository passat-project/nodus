import { describe, expect, it, vi } from 'vitest';

import type {
  ChatEpisodeMessage,
  ChatEpisodeReader,
  ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import {
  ChatEpisodeEmbedService,
  MAX_CHAT_EMBED_CHUNKS_PER_PASS,
} from './chat-episode-embed.service.js';
import { SearchChunkProjectionLagError } from './search-chunks.repository.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const MSG_1 = '00000000-0000-4000-8000-000000000001';
const MSG_2 = '00000000-0000-4000-8000-000000000002';
const MSG_3 = '00000000-0000-4000-8000-000000000003';

/** Создаёт тестовое сообщение для проверок устойчивости векторизации эпизодов (#1278). */
function makeMessage(id: string, seq: number, text: string, minute = 0): ChatEpisodeMessage {
  const createdAt = new Date(Date.UTC(2026, 11, 6, 10, minute, 0));
  return {
    id,
    conversationId: CONV_ID,
    seq,
    threadRootId: null,
    authorId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    authorName: 'Иванов И.',
    primaryText: text,
    attachmentNames: [],
    createdAt,
    updatedAt: createdAt,
  };
}

/** Создаёт снимок скоупа с заданными сообщениями. */
function makeSnapshot(
  messages: ChatEpisodeMessage[],
  extra?: Partial<ChatEpisodeScopeSnapshot>,
): ChatEpisodeScopeSnapshot {
  return {
    conversationId: CONV_ID,
    threadRootId: null,
    conversationType: 'group',
    conversationLabel: 'Чат ГИП',
    confidential: false,
    deleted: false,
    threadRootMessage: null,
    messages,
    coveredMessageIds: messages.map((m) => m.id),
    ...extra,
  };
}

describe('ChatEpisodeEmbedService: pre-flight, fair-бюджет и append-only TOCTOU (#1278)', () => {
  /** Создаёт сервис с моками репозитория, эмбеддера и ридера чата. */
  function setup(readerOverrides?: Partial<ChatEpisodeReader>) {
    const chunksRepo = {
      findMainFeedTextSignatures: vi.fn(async () => []),
      findThreadTextSignatures: vi.fn(async () => []),
      findExistingThreadRootIdsByConversation: vi.fn(async (): Promise<string[]> => []),
      findDocIndexStatus: vi.fn(async (_t: string, ids: string[]) => ({
        ready: new Set(ids),
        confidential: new Set<string>(),
      })),
      syncSourceChunks: vi.fn(async () => undefined),
      deleteByConversation: vi.fn(async () => 2),
      deleteMessageTextByMessageIds: vi.fn(async () => 1),
    };
    const embeddings = {
      isAvailable: vi.fn(() => true),
      modelName: vi.fn(() => 'Qwen3-Embedding-4B-Q4_K_M'),
      embedDocuments: vi.fn(async (texts: readonly string[]) =>
        texts.map(() => new Array<number>(1024).fill(0.01)),
      ),
    };
    const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };
    const chatReader: ChatEpisodeReader = {
      resolveMessageTargets: vi.fn(async () => null),
      loadConversationMeta: vi.fn(async () => ({
        type: 'group' as const,
        label: 'Чат ГИП',
        confidential: false,
        deleted: false,
      })),
      loadThreadScope: vi.fn(async () => makeSnapshot([])),
      loadMainWindowScope: vi.fn(async () => makeSnapshot([])),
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
      listThreadRootIds: vi.fn(async () => []),
      ...readerOverrides,
    };
    const service = new ChatEpisodeEmbedService(
      chunksRepo as never,
      embeddings as never,
      logger as never,
      chatReader,
    );
    return { service, chunksRepo, embeddings };
  }

  it('pre-flight: при отсутствии якорей в search_documents НЕ зовёт GPU и бросает SearchChunkProjectionLagError', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Содержательное сообщение, которое ещё не успело доехать до search_documents по outbox',
    );
    const { service, chunksRepo, embeddings } = setup({
      loadMainWindowScope: vi.fn(async () => makeSnapshot([m1])),
    });
    chunksRepo.findDocIndexStatus.mockResolvedValueOnce({
      ready: new Set<string>(),
      confidential: new Set<string>(),
    });

    await expect(
      service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null }),
    ).rejects.toThrow(SearchChunkProjectionLagError);
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
    expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
  });

  it('pre-flight ADR-0050: если среди якорей есть confidential = true, сносит беседу без вызова GPU', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Конфиденциальное сообщение, обнаруженное на pre-flight проверке search_documents до GPU',
    );
    const { service, chunksRepo, embeddings } = setup({
      loadMainWindowScope: vi.fn(async () => makeSnapshot([m1])),
    });
    chunksRepo.findDocIndexStatus.mockResolvedValueOnce({
      ready: new Set<string>(),
      confidential: new Set<string>([MSG_1]),
    });

    const res = await service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null });
    expect(res.status).toBe('deleted');
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();
    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
  });

  it('fair-бюджет: ограничивает один проход MAX_CHAT_EMBED_CHUNKS_PER_PASS и возвращает hasMore: true', async () => {
    const messages = Array.from({ length: MAX_CHAT_EMBED_CHUNKS_PER_PASS + 6 }, (_, idx) =>
      makeMessage(
        `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        idx + 1,
        `Сообщение №${idx + 1}: подробное обсуждение раздела проектной документации по корпусу ${idx + 1}.`,
        idx * 15,
      ),
    );
    const { service, embeddings } = setup({
      loadMainWindowScope: vi.fn(async () => makeSnapshot(messages)),
    });

    const res = await service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null });
    expect(res).toEqual({
      status: 'updated',
      embedded: MAX_CHAT_EMBED_CHUNKS_PER_PASS,
      skipped: 0,
      deleted: 0,
      hasMore: true,
    });
    expect(embeddings.embedDocuments.mock.calls[0]![0]).toHaveLength(
      MAX_CHAT_EMBED_CHUNKS_PER_PASS,
    );
  });

  it('Progressive Append-Only Commit: при росте активного чата сохраняет закрытые окна и возвращает hasMore: true', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Закрытый первый эпизод по проектированию фундамента и бетонным работам объекта А',
      0,
    );
    const m2 = makeMessage(
      MSG_2,
      2,
      'Второй эпизод обсуждения поставки арматуры и согласования графика строительных работ',
      15,
    );
    const m3 = makeMessage(
      MSG_3,
      3,
      'Свежее сообщение, прилетевшее во второй эпизод прямо во время работы видеокарты',
      16,
    );
    const loadMainWindowScope = vi
      .fn<ChatEpisodeReader['loadMainWindowScope']>()
      .mockResolvedValueOnce(makeSnapshot([m1, m2]))
      .mockResolvedValueOnce(makeSnapshot([m1, m2, m3]));
    const { service, chunksRepo } = setup({ loadMainWindowScope });

    const res = await service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null });
    expect(res).toEqual({
      status: 'updated',
      embedded: 1,
      skipped: 0,
      deleted: 0,
      hasMore: true,
    });
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledWith(
      [expect.objectContaining({ sourceId: MSG_1 })],
      [],
    );
  });

  it('TOCTOU на единственном открытом окне: после ретрая возвращает hasMore: true без падения задачи', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Первая реплика активного окна по согласованию сметы и инженерных сетей корпуса',
      0,
    );
    const m2 = makeMessage(
      MSG_2,
      2,
      'Вторая реплика того же окна, пришедшая во время первого прогона на видеокарте',
      1,
    );
    const m3 = makeMessage(
      MSG_3,
      3,
      'Третья реплика того же окна, пришедшая во время автоматического ретрая TOCTOU',
      2,
    );
    const loadMainWindowScope = vi
      .fn<ChatEpisodeReader['loadMainWindowScope']>()
      .mockResolvedValueOnce(makeSnapshot([m1]))
      .mockResolvedValueOnce(makeSnapshot([m1, m2]))
      .mockResolvedValueOnce(makeSnapshot([m1, m2, m3]));
    const { service, chunksRepo } = setup({ loadMainWindowScope });

    const res = await service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null });
    expect(res).toEqual({
      status: 'unchanged',
      embedded: 0,
      skipped: 0,
      deleted: 0,
      hasMore: true,
    });
    expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
  });
});
