import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../../src/app.module.js';
import { truncateAndNormalizeVector } from '../../src/core/ai-search/vector-math.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { computeChunkSha256 } from '../../src/modules/search/chunks/search-chunker.js';
import { SearchChunksRepository } from '../../src/modules/search/chunks/search-chunks.repository.js';
import { ensureTestDatabase } from './test-db.js';

/** Создаёт 1024-мерный L2-нормализованный вектор с пиками в заданных осях для детерминированного HNSW-теста. */
function makeUnitVector1024(weights: ReadonlyArray<[number, number]>): number[] {
  const raw = new Array<number>(1024).fill(0);
  for (const [axis, value] of weights) {
    raw[axis] = value;
  }
  return truncateAndNormalizeVector(raw, 1024);
}

/**
 * Интеграционный тест единой векторной таблицы `search_chunks` (`pgvector`, #1251):
 * - проверяет расширение `vector` и HNSW-индекс `search_chunks_embedding_hnsw_idx`;
 * - проверяет запись, инкрементальный upsert, `hnsw.iterative_scan = relaxed_order` + `ef_search = 100`;
 * - проверяет pre-filter по `spaceIds`, `doc.confidential = false` (ADR-0050) и каскадные удаления.
 */
describe('pgvector и таблица search_chunks (#1251)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let chunksRepo: SearchChunksRepository;

  const spaceA = randomUUID();
  const spaceB = randomUUID();
  const pageFire = randomUUID();
  const pageConcrete = randomUUID();
  const pageForeign = randomUUID();
  const pageConfidential = randomUUID();
  const fileAttachment = randomUUID();
  const fileDetached = randomUUID();
  const allPages = [pageFire, pageConcrete, pageForeign, pageConfidential];

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    chunksRepo = module.get(SearchChunksRepository);

    const now = new Date();
    // Создаём живой файл в `file_objects`, т.к. векторный поиск фильтрует удалённые и заражённые файлы (#1264).
    const ownerRow = await prisma.user.findFirst({ select: { id: true } });
    const ownerId = ownerRow?.id ?? randomUUID();
    await prisma.fileObject.create({
      data: {
        id: fileAttachment,
        ownerId,
        bucket: 'nodus-files',
        key: `test/${fileAttachment}`,
        version: 1,
        name: 'схема.pdf',
        mime: 'application/pdf',
        size: 1024,
        scanStatus: 'clean',
      },
    });
    // Создаём готовую страницу в `file_text_pages`: DB-гарда `buildUpsertChunksBatchSql` (W11-05, #1709)
    // требует живой незаражённый файл с готовым OCR/текстом.
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO file_text_pages (file_id, version, page, text, source, ocr_status)
      VALUES (${fileAttachment}::uuid, 1, 1, 'Схема пожарной безопасности эвакуационный выход', 'ocr', 'ready')
    `);
    const docs = [
      {
        id: pageFire,
        spaceId: spaceA,
        title: 'Регламент пожарной безопасности',
        confidential: false,
        attachmentFileIds: [fileAttachment],
      },
      {
        id: pageConcrete,
        spaceId: spaceA,
        title: 'Армирование монолитных плит',
        confidential: false,
        attachmentFileIds: [],
      },
      {
        id: pageForeign,
        spaceId: spaceB,
        title: 'Закрытая база другого отдела',
        confidential: false,
        attachmentFileIds: [],
      },
      {
        id: pageConfidential,
        spaceId: spaceA,
        title: 'Секретный документ',
        confidential: true,
        attachmentFileIds: [],
      },
    ];
    for (const d of docs) {
      await prisma.$executeRaw(Prisma.sql`
        INSERT INTO search_documents (
          source_type, source_id, title, body, keywords, space_id, attachment_file_ids,
          confidential, registered, acl_kind, payload, source_created_at, source_updated_at
        )
        VALUES (
          'kb_page', ${d.id}::uuid, ${d.title}, ${d.title}, '', ${d.spaceId}::uuid,
          ${d.attachmentFileIds}::uuid[],
          ${d.confidential}, true, 'kb', '{}'::jsonb, ${now}, ${now}
        )
      `);
    }
  }, 60_000);

  afterAll(async () => {
    if (prisma) {
      await prisma.$executeRaw(Prisma.sql`
        DELETE FROM search_chunks WHERE source_id = ANY(${allPages}::uuid[])
      `);
      await prisma.$executeRaw(Prisma.sql`
        DELETE FROM search_documents WHERE source_id = ANY(${allPages}::uuid[])
      `);
      await prisma.fileObject.deleteMany({ where: { id: fileAttachment } });
    }
    if (module) await module.close();
  });

  it('расширение pgvector и HNSW-индекс search_chunks_embedding_hnsw_idx развёрнуты миграцией', async () => {
    const ext = await prisma.$queryRaw<{ extname: string }[]>(Prisma.sql`
      SELECT extname FROM pg_extension WHERE extname = 'vector'
    `);
    expect(ext).toHaveLength(1);

    const idx = await prisma.$queryRaw<{ indexname: string }[]>(Prisma.sql`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'search_chunks'
        AND indexname IN ('search_chunks_embedding_hnsw_idx', 'search_chunks_kb_embedding_hnsw_idx')
    `);
    expect(idx).toHaveLength(2);

    const col = await prisma.$queryRaw<{ data_type: string }[]>(Prisma.sql`
      SELECT format_type(a.atttypid, a.atttypmod) AS data_type
      FROM pg_attribute a
      WHERE a.attrelid = 'search_chunks'::regclass AND a.attname = 'embedding'
    `);
    expect(col[0]?.data_type).toBe('halfvec(1024)');
  });

  it('выполняет upsert, HNSW-поиск (iterative_scan + ef_search=100) с pre-filter по spaceIds и confidential=false', async () => {
    const vecFire = makeUnitVector1024([[0, 1.0]]);
    const vecConcrete = makeUnitVector1024([[1, 1.0]]);
    const vecQueryFire = makeUnitVector1024([
      [0, 0.98],
      [1, 0.2],
    ]);

    const makeChunk = (
      sourceId: string,
      key: string,
      content: string,
      embedding: number[],
      extra: {
        fileId?: string | null;
        chunkIndex?: number;
        page?: number | null;
        headingSlug?: string | null;
        headingPath?: string | null;
        contextPrefix?: string;
        embeddingModel?: string;
      } = {},
    ) => ({
      sourceType: 'kb_page' as const,
      sourceId,
      fileId: extra.fileId ?? null,
      chunkIndex: extra.chunkIndex ?? 0,
      page: extra.page ?? null,
      headingSlug: extra.headingSlug ?? null,
      headingPath: extra.headingPath ?? null,
      contextPrefix: extra.contextPrefix ?? '[БЗ]',
      content,
      embeddingInput: key,
      contentSha256: computeChunkSha256('[БЗ]', key),
      embeddingModel: extra.embeddingModel ?? 'Qwen3-Embedding-4B-Q4_K_M',
      embedding,
    });

    await chunksRepo.syncSourceChunks(
      [
        makeChunk(
          pageFire,
          'fire',
          'Минимальная ширина эвакуационного выхода составляет 1,2 м.',
          vecFire,
          {
            headingSlug: 'evakuatsiya',
            headingPath: 'Пожарная безопасность → Эвакуация',
            contextPrefix: '[БЗ · Справочник → Регламент ПБ → Эвакуация]',
          },
        ),
        makeChunk(
          pageFire,
          'fire-pdf',
          'План эвакуации этажа с указанием пожарных кранов.',
          vecFire,
          {
            fileId: fileAttachment,
            page: 3,
            contextPrefix: '[БЗ · Регламент ПБ · схема.pdf · стр. 3/5]',
          },
        ),
        // Чанк старой модели эмбеддингов — обязан отфильтроваться по embeddingModel!
        makeChunk(pageFire, 'fire-legacy', 'Чанк старой модели эмбеддингов.', vecFire, {
          chunkIndex: 1,
          headingSlug: 'legacy',
          contextPrefix: '[БЗ · Старая модель]',
          embeddingModel: 'Legacy-Model-v0',
        }),
        makeChunk(
          pageConcrete,
          'concrete',
          'Диаметр рабочей арматуры монолитной плиты — 16 мм.',
          vecConcrete,
          {
            headingSlug: 'armirovanie',
            headingPath: 'Армирование',
            contextPrefix: '[БЗ · Справочник → Армирование]',
          },
        ),
        // Чужая БЗ с идеальным совпадением вектора — обязана отфильтроваться по spaceIds!
        makeChunk(pageForeign, 'foreign', 'Пожарная безопасность чужой базы знаний.', vecFire, {
          headingSlug: 'secret',
          contextPrefix: '[БЗ · Чужая]',
        }),
      ],
      [],
    );

    // Отвязанный/запрещённый файл (нет в `attachment_file_ids`) — откат ДО записи (ADR-0050: 0 строк at rest, #1269)!
    const detachedChunk = makeChunk(pageFire, 'fire-detached', 'Отвязанный старый файл.', vecFire, {
      fileId: fileDetached,
      page: 1,
      contextPrefix: '[БЗ · Регламент ПБ · старый.pdf · стр. 1/1]',
    });
    expect(await chunksRepo.syncSourceChunks([detachedChunk], [])).toEqual({
      inserted: 0,
      skippedConfidential: 0,
      skippedStaleAttachments: 1,
    });

    // Конфиденциальный документ с идеальным вектором — транзакция откатывается (ADR-0050: 0 строк at rest)!
    const confChunk = makeChunk(pageConfidential, 'conf', 'Конфиденциальные данные.', vecFire, {
      headingSlug: 'conf',
      contextPrefix: '[БЗ · Конфиденциально]',
    });
    expect(await chunksRepo.syncSourceChunks([confChunk], [])).toEqual({
      inserted: 0,
      skippedConfidential: 1,
    });

    // Проверяем повторный upsert (`ON CONFLICT ... DO UPDATE` с константным sentinel в PG 18).
    await chunksRepo.syncSourceChunks(
      [
        makeChunk(
          pageFire,
          'fire-v2',
          'Минимальная ширина эвакуационного выхода составляет 1,2 м (обновлено).',
          vecFire,
          {
            headingSlug: 'evakuatsiya',
            headingPath: 'Пожарная безопасность → Эвакуация',
            contextPrefix: '[БЗ · Справочник → Регламент ПБ → Эвакуация]',
          },
        ),
      ],
      [],
    );

    const hits = await chunksRepo.searchKbChunksByVector({
      queryVector: vecQueryFire,
      spaceIds: [spaceA],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      limit: 10,
      efSearch: 100,
    });

    // В выдаче только spaceA, confidential=false, активные вложения и активная embeddingModel
    // (2 чанка pageFire + 1 чанк pageConcrete; отвязанный fileDetached и Legacy-Model-v0 исключены).
    expect(hits).toHaveLength(3);
    expect(hits.every((h) => h.spaceId === spaceA)).toBe(true);
    expect(hits.some((h) => h.pageId === pageForeign)).toBe(false);
    expect(hits.some((h) => h.pageId === pageConfidential)).toBe(false);
    expect(hits.some((h) => h.content.includes('Отвязанный старый файл'))).toBe(false);
    expect(hits.some((h) => h.content.includes('старой модели'))).toBe(false);
    expect(hits.some((h) => h.content.includes('(обновлено)'))).toBe(true);
    // Ближайший вектор (`pageFire`) выше `pageConcrete`.
    expect(hits[0]!.pageId).toBe(pageFire);
    expect(hits[0]!.similarity).toBeGreaterThan(hits[2]!.similarity);

    // Заражённый файл (`scan_status = 'infected'`) обязан отфильтровываться из векторной выдачи (#1264).
    await prisma.fileObject.update({
      where: { id: fileAttachment },
      data: { scanStatus: 'infected' },
    });
    const hitsAfterQuarantine = await chunksRepo.searchKbChunksByVector({
      queryVector: vecQueryFire,
      spaceIds: [spaceA],
      embeddingModel: 'Qwen3-Embedding-4B-Q4_K_M',
      limit: 10,
      efSearch: 100,
    });
    expect(hitsAfterQuarantine).toHaveLength(2);
    await prisma.fileObject.update({
      where: { id: fileAttachment },
      data: { scanStatus: 'clean' },
    });

    // Проверяем сигнатуры (`fileDetached` не записался at rest по ADR-0050), чистку отвязанного вложения и каскадные удаления.
    const sigs = await chunksRepo.findSignaturesBySource('kb_page', pageFire);
    expect(sigs).toHaveLength(3);
    expect(
      await chunksRepo.deleteStaleAttachmentChunks('kb_page', pageFire, [fileAttachment]),
    ).toBe(0);
    expect(await chunksRepo.deleteStaleAttachmentChunks('kb_page', pageFire, [])).toBe(1);
    expect(await chunksRepo.findSignaturesBySource('kb_page', pageFire)).toHaveLength(2);
    expect(await chunksRepo.deleteBySpace(spaceA)).toBeGreaterThanOrEqual(3);
    expect(await chunksRepo.findSignaturesBySource('kb_page', pageFire)).toHaveLength(0);
  });
});
