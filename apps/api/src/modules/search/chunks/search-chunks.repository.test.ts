import { describe, expect, it, vi } from 'vitest';

import {
  buildDeleteEditedMessageTextByIdSql,
  buildDeleteMessageTextByIdsSql,
  buildLockNonConfidentialDocsSql,
} from './search-chunks-chat.sql.js';
import {
  SearchChunkProjectionLagError,
  SearchChunksRepository,
} from './search-chunks.repository.js';

describe('SearchChunksRepository (#1251)', () => {
  it('читает сигнатуры, синхронизирует upsert+delete в транзакции и выполняет каскадные удаления', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $executeRawUnsafe: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => [
        {
          source_type: 'kb_page',
          source_id: '11111111-1111-4111-8111-111111111111',
          confidential: false,
        },
      ]),
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [
        {
          id: 'c-1',
          file_id: null,
          chunk_index: 0,
          content_sha256: `${'a'.repeat(64)}  `,
          embedding_model: 'Qwen3-Embedding-4B-Q4_K_M',
        },
      ]),
      $executeRaw: vi.fn(async () => 2),
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };

    const repo = new SearchChunksRepository(prisma as never);

    const sigs = await repo.findSignaturesBySource(
      'kb_page',
      '11111111-1111-4111-8111-111111111111',
    );
    expect(sigs[0]?.contentSha256).toBe('a'.repeat(64));

    await repo.syncSourceChunks([], []);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    await repo.syncSourceChunks(
      [
        {
          sourceType: 'kb_page',
          sourceId: '11111111-1111-4111-8111-111111111111',
          fileId: null,
          chunkIndex: 0,
          page: null,
          headingSlug: 'intro',
          headingPath: null,
          contextPrefix: '[БЗ]',
          content: 'Текст',
          embeddingInput: '[БЗ]\nТекст',
          contentSha256: 'b'.repeat(64),
          embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
          embedding: [0.6, 0.8],
        },
      ],
      ['stale-id'],
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);

    expect(await repo.deleteBySource('letter', '11111111-1111-4111-8111-111111111111')).toBe(2);
    expect(await repo.deleteByFileIds([])).toBe(0);
    expect(await repo.deleteByFileIds(['f-1', 'f-1'])).toBe(2);
    expect(
      await repo.deleteStaleAttachmentChunks('letter', '11111111-1111-4111-8111-111111111111', []),
    ).toBe(2);
    expect(
      await repo.deleteStaleAttachmentChunks('letter', '11111111-1111-4111-8111-111111111111', [
        'f-1',
      ]),
    ).toBe(2);
    expect(await repo.deleteBySpace('space-1')).toBe(2);
  });

  it('searchKbChunksByVector выставляет set_config (iterative_scan/ef_search) и устойчив к NaN', async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi.fn(async () => [
        {
          page_id: 'p-1',
          space_id: 's-1',
          title: 'Регламент',
          heading_slug: 'glava-1',
          heading_path: 'Глава 1',
          context_prefix: '[БЗ]',
          content: 'Содержимое главы',
          similarity: 0.92,
        },
      ]),
    };
    const prisma = {
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };

    const repo = new SearchChunksRepository(prisma as never);
    expect(await repo.searchKbChunksByVector({ queryVector: [1, 0], spaceIds: [] })).toEqual([]);

    const hits = await repo.searchKbChunksByVector({
      queryVector: [1, 0],
      spaceIds: ['s-1'],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      limit: Number.NaN,
      efSearch: Number.POSITIVE_INFINITY,
    });
    // Один объединённый параметризованный вызов `SELECT set_config(...)` (экономия 3 RTT и защита от P2028, #1269).
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(hits).toEqual([
      {
        pageId: 'p-1',
        spaceId: 's-1',
        title: 'Регламент',
        headingSlug: 'glava-1',
        headingPath: 'Глава 1',
        contextPrefix: '[БЗ]',
        content: 'Содержимое главы',
        similarity: 0.92,
      },
    ]);
  });

  it('поддерживает методы чатовых эпизодов/тредов, MVCC-замок и батчевое удаление (#1269)', async () => {
    const convId = '11111111-1111-4111-8111-111111111111';
    const rootId = '22222222-2222-4222-8222-222222222222';
    const msgId = '33333333-3333-4333-8333-333333333333';
    const tx = {
      $executeRaw: vi.fn(async () => 2),
      $queryRaw: vi.fn(async () => []),
    };
    const prisma = {
      $queryRaw: vi.fn(async () => [
        {
          id: 'ch-1',
          source_id: msgId,
          file_id: null,
          chunk_index: 0,
          content_sha256: `${'c'.repeat(64)} `,
          embedding_model: 'Qwen3-Embedding-4B-Q4_K_M',
          cluster_message_ids: [msgId],
        },
      ]),
      $executeRaw: vi.fn(async () => 3),
      $transaction: vi.fn(async (fn: (client: typeof tx) => unknown) => fn(tx)),
    };
    const repo = new SearchChunksRepository(prisma as never);

    expect(await repo.findMainFeedTextSignatures(convId, [])).toEqual([]);
    const scoped = await repo.findMainFeedTextSignatures(convId, [msgId]);
    expect(scoped[0]?.clusterMessageIds).toEqual([msgId]);
    const fullMain = await repo.findMainFeedTextSignatures(convId);
    expect(fullMain[0]?.contentSha256).toBe('c'.repeat(64));
    const threadSigs = await repo.findThreadTextSignatures(convId, rootId);
    expect(threadSigs).toHaveLength(1);

    prisma.$queryRaw.mockResolvedValueOnce([{ thread_root_id: rootId }] as never);
    expect(await repo.findExistingThreadRootIdsByConversation(convId)).toEqual([rootId]);

    expect(await repo.deleteBySources('message', [])).toBe(0);
    expect(await repo.deleteBySources('message', [msgId, msgId])).toBe(3);
    expect(await repo.deleteMessageTextByMessageIds([])).toBe(0);
    expect(await repo.deleteMessageTextByMessageIds([msgId])).toBe(3);
    expect(await repo.deleteEditedMessageTextById(msgId)).toBe(3);
    // deleteByConversation выполняет 2 индексных DELETE + сброс `search_chat_backfill_state` в транзакции.
    expect(await repo.deleteByConversation(convId)).toBe(4);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(3);
    await repo.markChatBackfillCompleted(convId, 'Qwen3-Embedding-4B-Q4_K_M');
    expect(prisma.$executeRaw).toHaveBeenCalled();
  });

  it('различает ADR-0050 confidential и лаг outbox в syncSourceChunks, берёт FOR SHARE OF d и не трогает thread_root_id при правке (#1269)', async () => {
    const sampleChunk = {
      sourceType: 'message' as const,
      sourceId: '11111111-1111-4111-8111-111111111111',
      fileId: null,
      chunkIndex: 0,
      page: null,
      headingSlug: null,
      headingPath: null,
      contextPrefix: '[Чат]',
      content: 'Тест',
      embeddingInput: '[Чат]\nТест',
      contentSha256: 'd'.repeat(64),
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      embedding: [0.6, 0.8],
      clusterMessageIds: ['11111111-1111-4111-8111-111111111111'],
      conversationId: '22222222-2222-4222-8222-222222222222',
      threadRootId: null,
    };

    // Проверяем SQL-генераторы: именно `FOR SHARE OF d` (с возвратом `confidential` и `attachment_file_ids`) и `has_root_context = true`.
    const lockSql = buildLockNonConfidentialDocsSql([sampleChunk]);
    expect(lockSql?.sql).toContain('FOR SHARE OF d');
    expect(lockSql?.sql).toContain('d.confidential');
    expect(lockSql?.sql).toContain('d.attachment_file_ids');
    expect(lockSql?.sql).not.toContain('WHERE d.confidential = false');
    expect(lockSql?.sql).not.toContain('FOR KEY SHARE');
    const editSql = buildDeleteEditedMessageTextByIdSql(sampleChunk.sourceId);
    expect(editSql.sql).toContain('has_root_context = true');
    expect(editSql.sql).not.toContain('chunk_index = 0');
    const delSql = buildDeleteMessageTextByIdsSql([sampleChunk.sourceId]);
    expect(delSql.sql).toContain('has_root_context = true');

    // Кейс 1: родитель стал `confidential = true` уже на этапе `FOR SHARE OF d` → немедленный откат ДО `DELETE`/`INSERT`.
    const secondChunk = { ...sampleChunk, chunkIndex: 1 };
    const txConf = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          { source_type: 'message', source_id: sampleChunk.sourceId, confidential: true },
        ]),
    };
    const repoConf = new SearchChunksRepository({
      $transaction: vi.fn(async (fn: (c: typeof txConf) => unknown) => fn(txConf)),
    } as never);
    expect(await repoConf.syncSourceChunks([sampleChunk, secondChunk], ['stale-1'])).toEqual({
      inserted: 0,
      skippedConfidential: 2,
    });
    expect(txConf.$executeRaw).not.toHaveBeenCalled();

    // Кейс 2: родителя вообще нет в `search_documents` на этапе `FOR SHARE` (лаг outbox) → ретрай ДО `DELETE`/`INSERT` (закрывает MVCC-гонку READ COMMITTED).
    const txLag = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(async () => []),
    };
    const repoLag = new SearchChunksRepository({
      $transaction: vi.fn(async (fn: (c: typeof txLag) => unknown) => fn(txLag)),
    } as never);
    await expect(repoLag.syncSourceChunks([sampleChunk], [])).rejects.toBeInstanceOf(
      SearchChunkProjectionLagError,
    );
    expect(txLag.$executeRaw).not.toHaveBeenCalled();

    // Кейс 3: защита второй линии (если affected < slice.length после `FOR SHARE`) → всё равно ретрай!
    const txRace = {
      $executeRaw: vi.fn(async () => 0),
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          { source_type: 'message', source_id: sampleChunk.sourceId, confidential: false },
        ])
        .mockResolvedValueOnce([
          { source_type: 'message', source_id: sampleChunk.sourceId, confidential: false },
        ]),
    };
    const repoRace = new SearchChunksRepository({
      $transaction: vi.fn(async (fn: (c: typeof txRace) => unknown) => fn(txRace)),
    } as never);
    await expect(repoRace.syncSourceChunks([sampleChunk], [])).rejects.toBeInstanceOf(
      SearchChunkProjectionLagError,
    );

    // Кейс 4 (ADR-0050 TEXT_PURGED): вложение `fileId` убрано из `d.attachment_file_ids` при `confidential = false` → откат как `skippedStaleAttachments` (без сноса всей беседы)!
    const fileChunk = { ...sampleChunk, fileId: '99999999-9999-4999-8999-999999999999' };
    const txPurgedFile = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn().mockResolvedValueOnce([
        {
          source_type: 'message',
          source_id: fileChunk.sourceId,
          confidential: false,
          attachment_file_ids: [],
        },
      ]),
    };
    const repoPurged = new SearchChunksRepository({
      $transaction: vi.fn(async (fn: (c: typeof txPurgedFile) => unknown) => fn(txPurgedFile)),
    } as never);
    expect(await repoPurged.syncSourceChunks([fileChunk], [])).toEqual({
      inserted: 0,
      skippedConfidential: 0,
      skippedStaleAttachments: 1,
    });
    expect(txPurgedFile.$executeRaw).not.toHaveBeenCalled();

    // Кейс 5: курсорная страница `findMainFeedTextChunkKeysPage` маппит `(id, sourceId, chunkIndex)` без пика heap (I7).
    const prismaKeys = {
      $queryRaw: vi.fn(async () => [
        { id: 'ck-1', source_id: sampleChunk.sourceId, chunk_index: 0 },
      ]),
    };
    const repoKeys = new SearchChunksRepository(prismaKeys as never);
    expect(
      await repoKeys.findMainFeedTextChunkKeysPage(
        '33333333-3333-4333-8333-333333333333',
        null,
        2_000,
      ),
    ).toEqual([{ id: 'ck-1', sourceId: sampleChunk.sourceId, chunkIndex: 0 }]);
  });
});
