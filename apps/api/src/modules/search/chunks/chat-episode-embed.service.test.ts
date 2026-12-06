import { describe, expect, it, vi } from 'vitest';

import type {
  ChatEpisodeMessage,
  ChatEpisodeReader,
  ChatEpisodeScopeSnapshot,
} from '../../chat/chat-episode-reader.port.js';
import { buildChatEpisodeChunks } from './chat-episode-chunker.js';
import { ChatEpisodeEmbedService } from './chat-episode-embed.service.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const MSG_1 = '00000000-0000-4000-8000-000000000001';
const MSG_2 = '00000000-0000-4000-8000-000000000002';
const MSG_3 = '00000000-0000-4000-8000-000000000003';
const OLD_CHUNK_ID = '99999999-9999-4999-8999-999999999999';

/** Создаёт тестовое сообщение для проверок сервиса векторизации эпизодов. */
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

describe('ChatEpisodeEmbedService (#1269)', () => {
  /** Создаёт сервис с моками репозитория, эмбеддера и ридера чата. */
  function setup(readerOverrides?: Partial<ChatEpisodeReader>) {
    const chunksRepo = {
      findMainFeedTextSignatures: vi.fn(async () => []),
      findThreadTextSignatures: vi.fn(async () => []),
      findExistingThreadRootIdsByConversation: vi.fn(async (): Promise<string[]> => []),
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
    return { service, chunksRepo, embeddings, chatReader };
  }

  it('вычисляет только новые чанки, удаляет устаревшие и уважает truncated-защиту', async () => {
    const m1 = makeMessage(MSG_1, 1, 'Нужно согласовать замену щита автоматики по корпусу 3');
    const m2 = makeMessage(
      MSG_2,
      2,
      'Согласовано, заказываем оборудование у поставщика сегодня',
      2,
    );
    const snap = makeSnapshot([m1, m2], { truncated: true });
    const { service, chunksRepo, embeddings } = setup({
      loadMainWindowScope: vi.fn(async () => snap),
    });
    chunksRepo.findMainFeedTextSignatures.mockResolvedValueOnce([
      {
        id: OLD_CHUNK_ID,
        sourceId: MSG_2,
        fileId: null,
        chunkIndex: 0,
        contentSha256: 'old-sha',
        embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        // Сообщение MSG_3 вне окна `coveredMessageIds`: при `truncated: true` такой чанк НЕ должен удаляться!
        clusterMessageIds: [MSG_2, MSG_3],
      } as never,
    ]);

    const result = await service.processChatEpisode({
      conversationId: CONV_ID,
      threadRootId: null,
    });
    expect(result).toEqual({ status: 'updated', embedded: 1, skipped: 0, deleted: 0 });
    expect(embeddings.embedDocuments).toHaveBeenCalledTimes(1);
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: MSG_1, conversationId: CONV_ID, threadRootId: null }),
      ]),
      [],
    );
  });

  it('пропускает GPU, если SHA-256, модель и cluster_message_ids совпали, и уважает AbortSignal', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Достаточно длинное сообщение с инженерным содержанием для одного чанка эпизода',
    );
    const snap = makeSnapshot([m1]);
    const prepared = buildChatEpisodeChunks(snap)[0]!;
    const { service, chunksRepo, embeddings } = setup({
      loadMainWindowScope: vi.fn(async () => snap),
    });
    chunksRepo.findMainFeedTextSignatures.mockResolvedValueOnce([
      {
        id: OLD_CHUNK_ID,
        sourceId: MSG_1,
        fileId: null,
        chunkIndex: 0,
        contentSha256: prepared.contentSha256,
        embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        clusterMessageIds: [MSG_1],
      } as never,
    ]);

    expect(
      await service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null }),
    ).toEqual({ status: 'unchanged', embedded: 0, skipped: 1, deleted: 0 });
    expect(embeddings.embedDocuments).not.toHaveBeenCalled();

    const ac = new AbortController();
    ac.abort();
    await expect(
      service.processChatEpisode({ conversationId: CONV_ID, threadRootId: null }, ac.signal),
    ).rejects.toThrow(/aborted/i);
  });

  it('ADR-0050 TOCTOU: если беседа стала конфиденциальной во время GPU — сносит чанки и не пишет', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Обсуждение бюджета проекта и финальной стоимости субподрядных работ на объекте',
    );
    const loadMainWindowScope = vi
      .fn<ChatEpisodeReader['loadMainWindowScope']>()
      .mockResolvedValueOnce(makeSnapshot([m1]))
      .mockResolvedValueOnce(makeSnapshot([], { confidential: true }));
    const { service, chunksRepo } = setup({ loadMainWindowScope });

    const result = await service.processChatEpisode({
      conversationId: CONV_ID,
      threadRootId: null,
    });
    expect(result.status).toBe('deleted');
    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
    expect(chunksRepo.syncSourceChunks).not.toHaveBeenCalled();
  });

  it('потоковый processConversationBackfill проверяет TOCTOU пачки (не воскрешает удалённое) и чистит мёртвые треды', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Полный текст важного обсуждения проектной документации по разделу электрики',
    );
    const m2 = makeMessage(
      MSG_2,
      2,
      'Удаляемое во время бэкфилла ошибочное сообщение с лишними подробностями',
      2,
    );
    const deadThreadRoot = '00000000-0000-4000-8000-000000000777';
    const { service, chunksRepo } = setup({
      loadMainFeedBatch: vi.fn(async () => ({
        conversationId: CONV_ID,
        conversationType: 'group' as const,
        conversationLabel: 'Чат ГИП',
        confidential: false,
        deleted: false,
        messages: [m1, m2],
        nextAfterSeq: null,
      })),
      // Во время GPU сообщение m2 было удалено — перечитка возвращает только живое m1!
      loadMainMessagesByIds: vi.fn(async () => [m1]),
      listThreadRootIds: vi.fn(async () => []),
      loadThreadScope: vi.fn(async () => makeSnapshot([], { threadRootId: deadThreadRoot })),
    });
    chunksRepo.findExistingThreadRootIdsByConversation.mockResolvedValueOnce([deadThreadRoot]);
    chunksRepo.findThreadTextSignatures.mockResolvedValueOnce([
      {
        id: OLD_CHUNK_ID,
        sourceId: MSG_3,
        fileId: null,
        chunkIndex: 0,
        contentSha256: 'dead-thread-sha',
        embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
        clusterMessageIds: [MSG_3],
      } as never,
    ]);

    const res = await service.processConversationBackfill(CONV_ID);
    expect(res.status).toBe('updated');
    // Записался только пересобранный чанк с живым `m1` (без удалённого `m2`) + удалён мёртвый тред!
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: MSG_1, clusterMessageIds: [MSG_1] }),
      ]),
      [],
    );
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledWith([], [OLD_CHUNK_ID]);
  });

  it('при гонке ADR-0050 (skippedConfidential > 0) бэкфилл сносит беседу и НЕ ставит markChatBackfillCompleted (#1269)', async () => {
    const m1 = makeMessage(
      MSG_1,
      1,
      'Содержательное сообщение обсуждения условий контракта по инженерным сетям',
    );
    const { service, chunksRepo } = setup({
      loadMainFeedBatch: vi.fn(async () => ({
        conversationId: CONV_ID,
        conversationType: 'group' as const,
        conversationLabel: 'Чат ГИП',
        confidential: false,
        deleted: false,
        messages: [m1],
        nextAfterSeq: null,
      })),
      loadMainMessagesByIds: vi.fn(async () => [m1]),
    });
    const markChatBackfillCompleted = vi.fn(async () => undefined);
    Object.assign(chunksRepo, { markChatBackfillCompleted });
    chunksRepo.syncSourceChunks.mockResolvedValueOnce({
      inserted: 0,
      skippedConfidential: 1,
    } as never);

    const res = await service.processConversationBackfill(CONV_ID);
    expect(res.status).toBe('deleted');
    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
    expect(markChatBackfillCompleted).not.toHaveBeenCalled();
  });

  it('syncChatChunksInBoundedTxs немедленно прерывает запись следующих пачек при skippedConfidential > 0 (#1269)', async () => {
    // Генерируем > 40 чанков (2 пачки по 40 + 5), на 1-й пачке приходит `skippedConfidential: 1` → 2-я пачка НЕ вызывается.
    const manyMessages = Array.from({ length: 45 }, (_, idx) =>
      makeMessage(
        `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
        idx + 1,
        `Сообщение №${idx + 1}: подробное обсуждение раздела проектной документации по корпусу ${idx + 1}.`,
        idx * 15,
      ),
    );
    const { service, chunksRepo } = setup({
      loadMainWindowScope: vi.fn(async () => makeSnapshot(manyMessages)),
    });
    chunksRepo.syncSourceChunks.mockResolvedValueOnce({
      inserted: 0,
      skippedConfidential: 1,
    } as never);

    const res = await service.processChatEpisode({
      conversationId: CONV_ID,
      threadRootId: null,
      maxChunksPerPass: Number.POSITIVE_INFINITY,
    });
    expect(res.status).toBe('deleted');
    expect(chunksRepo.syncSourceChunks).toHaveBeenCalledTimes(1);
    expect(chunksRepo.deleteByConversation).toHaveBeenCalledWith(CONV_ID);
  });
});
