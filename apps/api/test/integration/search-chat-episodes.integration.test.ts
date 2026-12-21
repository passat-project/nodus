import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../../src/app.module.js';
import { truncateAndNormalizeVector } from '../../src/core/ai-search/vector-math.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { computeChunkSha256 } from '../../src/modules/search/chunks/search-chunker.js';
import {
  SearchChunkProjectionLagError,
  SearchChunksRepository,
} from '../../src/modules/search/chunks/search-chunks.repository.js';
import { SearchRepository } from '../../src/modules/search/search.repository.js';
import { ensureTestDatabase } from './test-db.js';

/** Создаёт 1024-мерный единичный вектор с пиками в указанных осях. */
function makeUnitVector1024(weights: ReadonlyArray<[number, number]>): number[] {
  const raw = new Array<number>(1024).fill(0);
  for (const [axis, value] of weights) raw[axis] = value;
  return truncateAndNormalizeVector(raw, 1024);
}

/**
 * Интеграционный тест эпизодов и тредов чата на живом PG 18 + pgvector (#1269):
 * - проверяет колонку `cluster_message_ids` и GIN-индекс `search_chunks_cluster_message_ids_gin_idx`;
 * - проверяет изоляцию `findMainFeedTextSignatures` и `findThreadTextSignatures`;
 * - проверяет возврат `clusterMessageIds` в `SearchRepository.findVectorCandidates`;
 * - проверяет синхронную очистку по участнику кластера (`deleteMessageTextByMessageIds`) без
 *   затрагивания файловых чанков (`file_id IS NOT NULL`) и `deleteByConversation` (ADR-0050).
 */
describe('Эпизоды и треды чата в search_chunks на PG 18 (#1269)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let chunksRepo: SearchChunksRepository;
  let searchRepo: SearchRepository;

  const convId = randomUUID();
  const msgRoot = randomUUID();
  const msgFollow = randomUUID();
  const msgReply = randomUUID();
  const msgReply2 = randomUUID();
  const filePdf = randomUUID();
  const model = 'Qwen3-Embedding-4B-Q4_K_M';

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    process.env.MAIL_RECEPTION_DISABLED = '1';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    chunksRepo = module.get(SearchChunksRepository);
    searchRepo = module.get(SearchRepository);

    const ownerRow = await prisma.user.findFirst({ select: { id: true } });
    const ownerId = ownerRow?.id ?? randomUUID();
    await prisma.fileObject.create({
      data: {
        id: filePdf,
        ownerId,
        bucket: 'nodus-files',
        key: `test/${filePdf}`,
        version: 1,
        name: 'насос.pdf',
        mime: 'application/pdf',
        size: 1024,
        scanStatus: 'clean',
      },
    });
    // Создаём готовую страницу в `file_text_pages` для DB-гарды вложений в `buildUpsertChunksBatchSql` (W11-05, #1709).
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO file_text_pages (file_id, version, page, text, source, ocr_status)
      VALUES (${filePdf}::uuid, 1, 1, 'Спецификация насоса Grundfos CR 32-4', 'ocr', 'ready')
    `);

    const now = new Date();
    const docs = [
      {
        id: msgRoot,
        body: 'Кто согласовал замену насоса Grundfos по корпусу 3?',
        payload: { conversationId: convId, seq: 1, threadRootId: null },
        attachments: [] as string[],
      },
      {
        id: msgFollow,
        body: 'Да, главный инженер подписал замену насоса до пятницы.',
        payload: { conversationId: convId, seq: 2, threadRootId: null },
        attachments: [filePdf],
      },
      {
        id: msgReply,
        body: 'В треде: протокол согласования насосной станции прикреплён.',
        payload: { conversationId: convId, seq: 3, threadRootId: msgRoot },
        attachments: [] as string[],
      },
      {
        id: msgReply2,
        body: 'Второе окно треда без контекста корня.',
        payload: { conversationId: convId, seq: 4, threadRootId: msgRoot },
        attachments: [] as string[],
      },
    ];
    for (const d of docs) {
      await prisma.searchDocument.create({
        data: {
          sourceType: 'message',
          sourceId: d.id,
          title: '',
          body: d.body,
          keywords: '',
          conversationId: convId,
          attachmentFileIds: d.attachments,
          confidential: false,
          registered: true,
          aclKind: 'conversation',
          payload: d.payload,
          sourceCreatedAt: now,
          sourceUpdatedAt: now,
        },
      });
    }
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.$executeRaw(
        Prisma.sql`DELETE FROM search_chunks WHERE source_type = 'message' AND source_id = ANY(${[msgRoot, msgFollow, msgReply, msgReply2]}::uuid[])`,
      );
      await prisma.searchDocument.deleteMany({
        where: {
          sourceType: 'message',
          sourceId: { in: [msgRoot, msgFollow, msgReply, msgReply2] },
        },
      });
      await prisma.fileObject.deleteMany({ where: { id: filePdf } });
    }
    if (module) await module.close();
  });

  it('сохраняет cluster_message_ids, изолирует ленту и тред и возвращает кластер в векторном поиске', async () => {
    const idx = await prisma.$queryRaw<Array<{ indexname: string }>>(Prisma.sql`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'search_chunks' AND indexname = 'search_chunks_cluster_message_ids_gin_idx'
    `);
    expect(idx).toHaveLength(1);

    const episodeVec = makeUnitVector1024([[7, 1]]);
    const threadVec = makeUnitVector1024([[11, 1]]);
    const fileVec = makeUnitVector1024([[19, 1]]);
    const mkMsgChunk = (
      sourceId: string,
      prefix: string,
      content: string,
      shaKey: string,
      embedding: number[],
      extra: Partial<Parameters<typeof chunksRepo.syncSourceChunks>[0][number]>,
    ) => ({
      sourceType: 'message' as const,
      sourceId,
      fileId: null,
      chunkIndex: 0,
      page: null,
      headingSlug: null,
      headingPath: null,
      contextPrefix: prefix,
      content,
      embeddingInput: `${prefix}\n${content}`,
      contentSha256: computeChunkSha256(prefix, shaKey),
      embeddingModel: model,
      embedding,
      conversationId: convId,
      threadRootId: null,
      ...extra,
    });

    await chunksRepo.syncSourceChunks(
      [
        mkMsgChunk(
          msgRoot,
          '[Чат · Корпус 3]',
          'Иванов: Кто согласовал замену насоса?\nПетров: Подписали до пятницы.',
          'episode-1',
          episodeVec,
          { clusterMessageIds: [msgRoot, msgFollow] },
        ),
        mkMsgChunk(
          msgReply,
          '[Тред · Корпус 3]',
          'Иванов: Вопрос\nСидоров: Протокол согласования насосной станции прикреплён.',
          'thread-1',
          threadVec,
          { clusterMessageIds: [msgReply], threadRootId: msgRoot, hasRootContext: true },
        ),
        mkMsgChunk(
          msgReply2,
          '[Тред · Корпус 3]',
          'Сидоров: Второе окно треда без выдержки корня.',
          'thread-2',
          threadVec,
          { clusterMessageIds: [msgReply2], threadRootId: msgRoot, hasRootContext: false },
        ),
        mkMsgChunk(
          msgFollow,
          '[Чат · насос.pdf · стр. 1/1]',
          'Спецификация насоса Grundfos CR 32-4',
          'pdf-1',
          fileVec,
          { fileId: filePdf, page: 1 },
        ),
      ],
      [],
    );

    // Изоляция: лента видит только `msgRoot`, тред видит только `msgReply` (хотя `msgRoot` в обоих кластерах!).
    const mainSigs = await chunksRepo.findMainFeedTextSignatures(convId, [msgRoot]);
    expect(mainSigs.map((s) => s.sourceId)).toEqual([msgRoot]);
    expect(mainSigs[0]!.clusterMessageIds).toEqual([msgRoot, msgFollow]);

    const threadSigs = await chunksRepo.findThreadTextSignatures(convId, msgRoot);
    expect(threadSigs.map((s) => s.sourceId).sort()).toEqual([msgReply, msgReply2].sort());
    expect(await chunksRepo.findExistingThreadRootIdsByConversation(convId)).toEqual([msgRoot]);

    // Векторный поиск возвращает `clusterMessageIds` для Parent–Child RRF-склейки.
    const hits = await searchRepo.findVectorCandidates(
      {
        q: 'насос',
        likePrefix: 'насос%',
        digits: '',
        actorId: randomUUID(),
        enabledTypes: ['message'],
        types: ['message'],
        visibility: Prisma.sql`doc.conversation_id = ${convId}::uuid`,
        conversationId: convId,
        counterpartyIds: [],
        sort: 'relevance',
        cursor: null,
        limit: 20,
        excludeConfidential: true,
      },
      { queryVector: episodeVec, embeddingModel: model, docLimit: 10 },
    );
    const epHit = hits.find((h) => h.sourceId === msgRoot);
    expect(epHit?.clusterMessageIds).toEqual([msgRoot, msgFollow]);

    // Синхронное удаление по НЕ-якорному участнику `msgFollow` удаляет чанк эпизода, но НЕ трогает PDF-чанк и тред.
    const deletedCount = await chunksRepo.deleteMessageTextByMessageIds([msgFollow]);
    expect(deletedCount).toBe(1);
    expect(await chunksRepo.findMainFeedTextSignatures(convId)).toEqual([]);
    expect(await chunksRepo.findThreadTextSignatures(convId, msgRoot)).toHaveLength(2);
    expect(
      await chunksRepo.findSignaturesBySource('message', msgFollow, { attachmentsOnly: true }),
    ).toHaveLength(1);

    // Индекс `messages_conv_main_created_idx` создан в той же миграции (#1269).
    const msgIdx = await prisma.$queryRaw<Array<{ indexname: string }>>(Prisma.sql`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'messages' AND indexname = 'messages_conv_main_created_idx'
    `);
    expect(msgIdx).toHaveLength(1);

    // Правка корня треда (`deleteEditedMessageTextById`) синхронно сносит ТОЛЬКО 0-й чанк треда с `has_root_context = true`
    // (`msgReply`), сохраняя 2-е окно треда `msgReply2` (`has_root_context = false`, #1269).
    expect(await chunksRepo.deleteEditedMessageTextById(msgRoot)).toBe(1);
    expect(
      (await chunksRepo.findThreadTextSignatures(convId, msgRoot)).map((s) => s.sourceId),
    ).toEqual([msgReply2]);

    // Удаление корня треда (`deleteMessageTextByMessageIds`) тоже НЕ сносит живые окна 1..N без `has_root_context`
    // (сохраняет ответы при надгробии #163 и защищает от запоздалого `TEXT_PURGED`), а `deleteByConversation` сносит всё.
    expect(await chunksRepo.deleteMessageTextByMessageIds([msgRoot])).toBe(0);
    expect(await chunksRepo.findThreadTextSignatures(convId, msgRoot)).toHaveLength(1);

    // ADR-0050: `deleteByConversation` сносит оставшиеся чанки беседы (вкл. `msgReply2` и PDF-чанк `filePdf`).
    expect(await chunksRepo.deleteByConversation(convId)).toBe(2);
    expect(await chunksRepo.findThreadTextSignatures(convId, msgRoot)).toEqual([]);
    await prisma.searchDocument.update({
      where: { sourceType_sourceId: { sourceType: 'message', sourceId: msgRoot } },
      data: { confidential: true },
    });
    const confRes = await chunksRepo.syncSourceChunks(
      [
        mkMsgChunk(
          msgRoot,
          '[Чат]',
          'Секретный текст не должен записаться',
          'secret-attempt',
          episodeVec,
          { clusterMessageIds: [msgRoot] },
        ),
      ],
      [],
    );
    expect(confRes).toEqual({ inserted: 0, skippedConfidential: 1 });
    expect(await chunksRepo.findMainFeedTextSignatures(convId)).toEqual([]);

    const missingMsgId = randomUUID();
    // #1278: `findDocIndexStatus` на реальной БД разделяет `ready`, `confidential` и отсутствующий id.
    const docStatus = await chunksRepo.findDocIndexStatus('message', [
      msgRoot,
      msgFollow,
      missingMsgId,
    ]);
    expect([...docStatus.confidential]).toEqual([msgRoot]);
    expect([...docStatus.ready]).toEqual([msgFollow]);

    await expect(
      chunksRepo.syncSourceChunks(
        [
          mkMsgChunk(missingMsgId, '[Чат]', 'Лаг проекции outbox', 'lag-attempt', episodeVec, {
            clusterMessageIds: [missingMsgId],
          }),
        ],
        [],
      ),
    ).rejects.toBeInstanceOf(SearchChunkProjectionLagError);
  });
});
