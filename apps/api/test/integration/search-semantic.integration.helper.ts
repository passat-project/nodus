import { randomUUID } from 'node:crypto';
import type { AuthUser } from '@nodus/contracts';

import { truncateAndNormalizeVector } from '../../src/core/ai-search/vector-math.js';
import type { PrismaService } from '../../src/core/database/prisma.service.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { computeChunkSha256 } from '../../src/modules/search/chunks/search-chunker.js';
import type { SearchChunksRepository } from '../../src/modules/search/chunks/search-chunks.repository.js';

/** Имя тестовой модели эмбеддингов в интеграционном сценарии #1252. */
export const SEMANTIC_TEST_MODEL = 'Qwen3-Embedding-4B-Q4_K_M';

/** Строит 1024-мерный единичный вектор с пиком на заданной оси для детерминированного HNSW-теста. */
export function semanticUnitVec(axis: number): number[] {
  const raw = new Array<number>(1024).fill(0);
  raw[axis] = 1;
  return truncateAndNormalizeVector(raw, 1024);
}

/** Идентификаторы и актор тестовой сцены гибридного поиска (#1252). */
export interface SemanticFixtureContext {
  run: string;
  alice: AuthUser;
  bobId: string;
  spaceOpen: string;
  spaceForeign: string;
  taskNoVector: string;
  taskForeign: string;
  kbFirePage: string;
  kbForeignPage: string;
  kbNoisePage: string;
  letterConfidential: string;
  msgForeign: string;
  allDocIds: string[];
}

/** Создаёт пользователей, БЗ, `search_documents` и `search_chunks` для сцены #1252. */
export async function seedSemanticFixture(
  prisma: PrismaService,
  chunksRepo: SearchChunksRepository,
): Promise<SemanticFixtureContext> {
  const run = randomUUID().slice(0, 8);
  const aliceId = randomUUID();
  const bobId = randomUUID();
  const spaceOpen = randomUUID();
  const spaceForeign = randomUUID();
  const taskNoVector = randomUUID();
  const taskForeign = randomUUID();
  const kbFirePage = randomUUID();
  const kbForeignPage = randomUUID();
  const kbNoisePage = randomUUID();
  const letterConfidential = randomUUID();
  const convForeign = randomUUID();
  const msgForeign = randomUUID();
  const allDocIds = [
    taskNoVector,
    taskForeign,
    kbFirePage,
    kbForeignPage,
    kbNoisePage,
    letterConfidential,
    msgForeign,
  ];

  const alice: AuthUser = {
    id: aliceId,
    email: `alice-${run}@nodus.test`,
    displayName: `Алиса Тест${run}`,
    permissions: [],
  };

  await prisma.user.createMany({
    data: [
      {
        id: aliceId,
        email: alice.email,
        firstName: 'Алиса',
        lastName: `Тест${run}`,
        displayName: alice.displayName,
        passwordHash: 'x',
      },
      {
        id: bobId,
        email: `bob-${run}@nodus.test`,
        firstName: 'Боб',
        lastName: `Тест${run}`,
        displayName: `Боб Тест${run}`,
        passwordHash: 'x',
      },
    ],
  });
  await prisma.kbSpace.createMany({
    data: [
      {
        id: spaceOpen,
        name: `Нормы ${run}`,
        slug: `norms-${run}`,
        kind: 'corporate',
        readMode: 'all',
        createdById: aliceId,
      },
      {
        id: spaceForeign,
        name: `Закрытая ${run}`,
        slug: `secret-${run}`,
        kind: 'corporate',
        readMode: 'restricted',
        createdById: bobId,
      },
    ],
  });

  const now = new Date();
  const docs = [
    {
      type: 'task',
      id: taskNoVector,
      title: `Проверка эвакуации маркер${run}`,
      body: `Проверить ширину проходов по маркер${run}`,
      spaceId: null,
      convId: null,
      authorId: aliceId,
      participants: [aliceId],
      confidential: false,
      aclKind: 'task',
      payload: { number: 701, projectId: null, deadline: null },
    },
    {
      type: 'task',
      id: taskForeign,
      title: `Чужая задача маркер${run}`,
      body: `Невидимый текст маркер${run}`,
      spaceId: null,
      convId: null,
      authorId: bobId,
      participants: [bobId],
      confidential: false,
      aclKind: 'task',
      payload: { number: 702, projectId: null, deadline: null },
    },
    {
      type: 'kb_page',
      id: kbFirePage,
      title: `Регламент ПБ ${run}`,
      body: 'Нормативы безопасности',
      spaceId: spaceOpen,
      convId: null,
      authorId: null,
      participants: [],
      confidential: false,
      aclKind: 'kb',
      payload: { spaceId: spaceOpen, spaceKind: 'corporate', pathLabel: 'Нормы' },
    },
    {
      type: 'kb_page',
      id: kbForeignPage,
      title: `Закрытый регламент ${run}`,
      body: 'Секрет закрытой БЗ',
      spaceId: spaceForeign,
      convId: null,
      authorId: null,
      participants: [],
      confidential: false,
      aclKind: 'kb',
      payload: { spaceId: spaceForeign, spaceKind: 'corporate', pathLabel: 'Закрытая' },
    },
    {
      type: 'kb_page',
      id: kbNoisePage,
      title: `График отпусков ${run}`,
      body: 'Отдых сотрудников',
      spaceId: spaceOpen,
      convId: null,
      authorId: null,
      participants: [],
      confidential: false,
      aclKind: 'kb',
      payload: { spaceId: spaceOpen, spaceKind: 'corporate', pathLabel: 'HR' },
    },
    {
      type: 'letter',
      id: letterConfidential,
      title: `Секретное письмо маркер${run}`,
      body: `Конфиденциальная переписка маркер${run}`,
      spaceId: null,
      convId: null,
      authorId: aliceId,
      participants: [aliceId],
      confidential: true,
      aclKind: 'letter',
      payload: { regNumber: `С-${run}`, counterpartyId: null, direction: 'incoming' },
    },
    {
      type: 'message',
      id: msgForeign,
      title: '',
      body: `Чужой чат маркер${run}`,
      spaceId: null,
      convId: convForeign,
      authorId: bobId,
      participants: [],
      confidential: false,
      aclKind: 'conversation',
      payload: { conversationId: convForeign, seq: 1, threadRootId: null },
    },
  ];

  for (const d of docs) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO search_documents (
        source_type, source_id, title, body, keywords, space_id, conversation_id,
        author_id, participant_ids, confidential, registered, acl_kind, payload,
        source_created_at, source_updated_at
      )
      VALUES (
        ${d.type}, ${d.id}::uuid, ${d.title}, ${d.body}, '', ${d.spaceId}::uuid,
        ${d.convId}::uuid, ${d.authorId}::uuid, ${d.participants}::uuid[],
        ${d.confidential}, true, ${d.aclKind}, ${JSON.stringify(d.payload)}::jsonb,
        ${now}, ${now}
      )
    `);
  }

  await chunksRepo.syncSourceChunks(
    [
      {
        sourceType: 'kb_page',
        sourceId: kbFirePage,
        fileId: null,
        chunkIndex: 0,
        page: null,
        headingSlug: 'evakuatsiya',
        headingPath: 'Пожарная безопасность → Эвакуация',
        contextPrefix: '[БЗ · Регламент ПБ → Эвакуация]',
        content: 'Минимальная ширина эвакуационного выхода равна 1,2 м.',
        embeddingInput: 'kb-fire',
        contentSha256: computeChunkSha256('[БЗ]', 'kb-fire'),
        embeddingModel: SEMANTIC_TEST_MODEL,
        embedding: semanticUnitVec(0),
      },
      {
        sourceType: 'kb_page',
        sourceId: kbForeignPage,
        fileId: null,
        chunkIndex: 0,
        page: null,
        headingSlug: 'secret',
        headingPath: 'Секрет',
        contextPrefix: '[БЗ · Закрытая]',
        content: 'Минимальная ширина эвакуационного выхода в закрытой БЗ.',
        embeddingInput: 'kb-foreign',
        contentSha256: computeChunkSha256('[БЗ]', 'kb-foreign'),
        embeddingModel: SEMANTIC_TEST_MODEL,
        embedding: semanticUnitVec(0),
      },
      {
        sourceType: 'kb_page',
        sourceId: kbNoisePage,
        fileId: null,
        chunkIndex: 0,
        page: null,
        headingSlug: 'hr',
        headingPath: 'Отпуска',
        contextPrefix: '[БЗ · HR]',
        content: 'Порядок согласования отпусков.',
        embeddingInput: 'kb-noise',
        contentSha256: computeChunkSha256('[БЗ]', 'kb-noise'),
        embeddingModel: SEMANTIC_TEST_MODEL,
        embedding: semanticUnitVec(2),
      },
    ],
    [],
  );

  return {
    run,
    alice,
    bobId,
    spaceOpen,
    spaceForeign,
    taskNoVector,
    taskForeign,
    kbFirePage,
    kbForeignPage,
    kbNoisePage,
    letterConfidential,
    msgForeign,
    allDocIds,
  };
}

/** Очищает все тестовые строки сцены #1252 из БД. */
export async function cleanupSemanticFixture(
  prisma: PrismaService,
  ctx: SemanticFixtureContext,
): Promise<void> {
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_queries WHERE actor_id = ${ctx.alice.id}::uuid`,
  );
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_chunks WHERE source_id = ANY(${ctx.allDocIds}::uuid[])`,
  );
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_documents WHERE source_id = ANY(${ctx.allDocIds}::uuid[])`,
  );
  await prisma.kbSpace.deleteMany({ where: { id: { in: [ctx.spaceOpen, ctx.spaceForeign] } } });
  await prisma.user.deleteMany({ where: { id: { in: [ctx.alice.id, ctx.bobId] } } });
}
