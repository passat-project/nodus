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
  projectTypeId: string;
  projectSecret: string;
  spaceForeign: string;
  spaceIds: string[];
  taskNoVector: string;
  taskForeign: string;
  kbFirePage: string;
  kbForeignPage: string;
  kbArchivedPage: string;
  letterConfidential: string;
  msgForeign: string;
  allDocIds: string[];
}

type DocRow = [
  type: string,
  id: string,
  title: string,
  body: string,
  aclKind: string,
  payload: Record<string, unknown>,
  extra?: Partial<{
    projectId: string;
    spaceId: string;
    convId: string;
    authorId: string;
    participants: string[];
    confidential: boolean;
  }>,
];

/** Вставляет набор документов в `search_documents` для интеграционного теста. */
async function insertSearchDocs(prisma: PrismaService, docs: DocRow[]): Promise<void> {
  const now = new Date();
  for (const [type, id, title, body, aclKind, payload, extra = {}] of docs) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO search_documents (
        source_type, source_id, title, body, keywords, project_id, space_id, conversation_id,
        author_id, participant_ids, confidential, registered, acl_kind, payload,
        source_created_at, source_updated_at
      )
      VALUES (
        ${type}, ${id}::uuid, ${title}, ${body}, '', ${extra.projectId ?? null}::uuid,
        ${extra.spaceId ?? null}::uuid, ${extra.convId ?? null}::uuid,
        ${extra.authorId ?? null}::uuid, ${extra.participants ?? []}::uuid[],
        ${extra.confidential ?? false}, true, ${aclKind},
        ${JSON.stringify(payload)}::jsonb, ${now}, ${now}
      )
    `);
  }
}

/** Строит один чанк для HNSW-индекса сцены #1252. */
function makeChunk(
  sourceType: 'kb_page' | 'task' | 'project' | 'letter' | 'message',
  sourceId: string,
  axis: number,
  content: string,
  headingSlug: string | null = null,
  headingPath: string | null = null,
) {
  return {
    sourceType,
    sourceId,
    fileId: null,
    chunkIndex: 0,
    page: null,
    headingSlug,
    headingPath,
    contextPrefix: `[${sourceType}]`,
    content,
    embeddingInput: `${sourceType}:${sourceId}`,
    contentSha256: computeChunkSha256(`[${sourceType}]`, content),
    embeddingModel: SEMANTIC_TEST_MODEL,
    embedding: semanticUnitVec(axis),
  };
}

/** Создаёт пользователей, секретный проект, БЗ (в т.ч. архивную), `search_documents` и векторы `search_chunks` (#1252). */
export async function seedSemanticFixture(
  prisma: PrismaService,
  chunksRepo: SearchChunksRepository,
): Promise<SemanticFixtureContext> {
  const run = randomUUID().slice(0, 8);
  const id = randomUUID;
  const [aliceId, bobId, projectTypeId, projectSecret] = [id(), id(), id(), id()];
  const [spaceOpen, spaceForeign, spaceArchived] = [id(), id(), id()];
  const [taskNoVector, taskForeign, kbFirePage, kbForeignPage, kbArchivedPage, kbNoisePage] = [
    id(),
    id(),
    id(),
    id(),
    id(),
    id(),
  ];
  const [letterConfidential, convForeign, msgForeign] = [id(), id(), id()];
  const alice: AuthUser = {
    id: aliceId,
    email: `alice-${run}@nodus.test`,
    displayName: `Алиса Тест${run}`,
    permissions: [],
  };
  const mkUser = (id: string, first: string, email: string) => ({
    id,
    email,
    firstName: first,
    lastName: `Тест${run}`,
    displayName: `${first} Тест${run}`,
    passwordHash: 'x',
  });
  await prisma.user.createMany({
    data: [mkUser(aliceId, 'Алиса', alice.email), mkUser(bobId, 'Боб', `bob-${run}@nodus.test`)],
  });
  await prisma.projectType.create({
    data: {
      id: projectTypeId,
      name: `Тип ${run}`,
      workflowId: '51000000-0000-4000-8000-000000000001',
    },
  });
  await prisma.project.create({
    data: {
      id: projectSecret,
      name: `Секретный проект ${run}`,
      typeId: projectTypeId,
      workflowId: '51000000-0000-4000-8000-000000000001',
      stageId: '51000000-0000-4000-8100-000000000001',
      managerId: bobId,
      creatorId: bobId,
      visibility: 'secret',
    },
  });
  const mkSpace = (
    id: string,
    name: string,
    slug: string,
    readMode: 'all' | 'restricted',
    createdById: string,
    archivedAt?: Date,
  ) => ({ id, name, slug, kind: 'corporate' as const, readMode, createdById, archivedAt });
  await prisma.kbSpace.createMany({
    data: [
      mkSpace(spaceOpen, `Нормы ${run}`, `norms-${run}`, 'all', aliceId),
      mkSpace(spaceForeign, `Закрытая ${run}`, `secret-${run}`, 'restricted', bobId),
      mkSpace(spaceArchived, `Архив ${run}`, `arch-${run}`, 'all', aliceId, new Date()),
    ],
  });

  const kbDoc = (
    id: string,
    title: string,
    body: string,
    spaceId: string,
    path: string,
  ): DocRow => [
    'kb_page',
    id,
    title,
    body,
    'kb',
    { spaceId, spaceKind: 'corporate', pathLabel: path },
    { spaceId },
  ];
  const taskDoc = (id: string, title: string, body: string, num: number, uid: string): DocRow => [
    'task',
    id,
    title,
    body,
    'task',
    { number: num, projectId: null, deadline: null },
    { authorId: uid, participants: [uid] },
  ];
  const docs: DocRow[] = [
    taskDoc(
      taskNoVector,
      `Проверка эвакуации маркер${run}`,
      `Проверить ширину проходов по маркер${run}`,
      701,
      aliceId,
    ),
    taskDoc(taskForeign, `Чужая задача маркер${run}`, `Невидимый текст маркер${run}`, 702, bobId),
    [
      'project',
      projectSecret,
      `Секретный проект ${run}`,
      `Закрытый объект маркер${run}`,
      'project',
      { code: `SEC-${run}`, status: 'active' },
      { projectId: projectSecret, authorId: bobId, participants: [bobId] },
    ],
    kbDoc(kbFirePage, `Регламент ПБ ${run}`, 'Нормативы безопасности', spaceOpen, 'Нормы'),
    kbDoc(
      kbForeignPage,
      `Закрытый регламент ${run}`,
      'Секрет закрытой БЗ',
      spaceForeign,
      'Закрытая',
    ),
    kbDoc(
      kbArchivedPage,
      `Архивный регламент ${run}`,
      'Статья архивной БЗ',
      spaceArchived,
      'Архив',
    ),
    kbDoc(kbNoisePage, `График отпусков ${run}`, 'Отдых сотрудников', spaceOpen, 'HR'),
    [
      'letter',
      letterConfidential,
      `Секретное письмо маркер${run}`,
      `Конфиденциальная переписка маркер${run}`,
      'letter',
      { regNumber: `С-${run}`, counterpartyId: null, direction: 'incoming' },
      { authorId: aliceId, participants: [aliceId], confidential: true },
    ],
    [
      'message',
      msgForeign,
      '',
      `Чужой чат маркер${run}`,
      'conversation',
      { conversationId: convForeign, seq: 1, threadRootId: null },
      { convId: convForeign, authorId: bobId },
    ],
  ];
  await insertSearchDocs(prisma, docs);
  const allDocIds = docs.map((d) => d[1]);

  // Сеем векторы для ВСЕХ защищённых сущностей (defense-in-depth): pre-filter и
  // `doc.confidential = false` обязаны отсекать их в HNSW-ветке `search_chunks`.
  const c = makeChunk;
  const fire = 'Ширина эвакуационного выхода';
  await chunksRepo.syncSourceChunks(
    [
      c(
        'kb_page',
        kbFirePage,
        0,
        'Минимальная ширина эвакуационного выхода равна 1,2 м.',
        'evakuatsiya',
        'Пожарная безопасность → Эвакуация',
      ),
      c('kb_page', kbForeignPage, 0, `${fire} в закрытой БЗ.`),
      c('kb_page', kbArchivedPage, 0, `${fire} в архивной БЗ.`),
      c('kb_page', kbNoisePage, 2, 'Порядок согласования отпусков.'),
      c('task', taskForeign, 0, `${fire} в чужой задаче.`),
      c('project', projectSecret, 0, `${fire} в секретном проекте.`),
      c('message', msgForeign, 0, `${fire} в чужом чате.`),
    ],
    [],
  );
  // Конфиденциальное письмо проверяем отдельным вызовом: ADR-0050 откатывает транзакцию (0 строк at rest).
  await chunksRepo.syncSourceChunks(
    [c('letter', letterConfidential, 0, `${fire} в секретном письме.`)],
    [],
  );

  return {
    run,
    alice,
    bobId,
    projectTypeId,
    projectSecret,
    spaceForeign,
    spaceIds: [spaceOpen, spaceForeign, spaceArchived],
    taskNoVector,
    taskForeign,
    kbFirePage,
    kbForeignPage,
    kbArchivedPage,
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
  const { alice, bobId, allDocIds, spaceIds, projectSecret, projectTypeId } = ctx;
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_queries WHERE actor_id = ${alice.id}::uuid`,
  );
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_chunks WHERE source_id = ANY(${allDocIds}::uuid[])`,
  );
  await prisma.$executeRaw(
    Prisma.sql`DELETE FROM search_documents WHERE source_id = ANY(${allDocIds}::uuid[])`,
  );
  await prisma.kbSpace.deleteMany({ where: { id: { in: spaceIds } } });
  await prisma.project.deleteMany({ where: { id: projectSecret } });
  await prisma.projectType.deleteMany({ where: { id: projectTypeId } });
  await prisma.user.deleteMany({ where: { id: { in: [alice.id, bobId] } } });
}
