/* eslint-disable max-lines, nodus-internal/max-lines-warn -- комплексный интеграционный сценарий 5 инвариантов PR 4B (#1709) на одной фикстуре БД */
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  KB_EVENTS,
  Permission,
  PROJECT_EVENTS,
  searchRequestSchema,
  type AuthUser,
} from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { truncateAndNormalizeVector } from '../../src/core/ai-search/vector-math.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { FileAccessRegistry } from '../../src/core/ports/file-access.registry.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { TaskChatService } from '../../src/modules/chat/task-chat/task-chat.service.js';
import { KbProjectPrivacyHandler } from '../../src/modules/kb/events/kb-project-privacy.handler.js';
import { computeChunkSha256 } from '../../src/modules/search/chunks/search-chunker.js';
import { SearchChunksRepository } from '../../src/modules/search/chunks/search-chunks.repository.js';
import { SearchIndexRunner } from '../../src/modules/search/search-index.handlers.js';
import { SearchIndexRepository } from '../../src/modules/search/search-index.repository.js';
import { SearchIndexService } from '../../src/modules/search/search-index.service.js';
import { SearchService } from '../../src/modules/search/search.service.js';
import { ensureTestDatabase } from './test-db.js';

const RUN = randomUUID().slice(0, 8);
const TOKEN = `волна4б${RUN}`;

/** Детерминированный 1024d вектор для записи тестовых чанков в `search_chunks`. */
function unitVec(axis: number): number[] {
  const raw = new Array<number>(1024).fill(0);
  raw[axis] = 1;
  return truncateAndNormalizeVector(raw, 1024);
}

/**
 * Интеграционный контур PR 4B (#1709) на реальной PostgreSQL:
 * 1) `ai_excluded`: участник видит задачу секретного проекта в `mode=instant`, но не в `excludeConfidential=true` / `search_chunks`;
 * 2) исключённый из секретного проекта сотрудник не видит чат задачи, его сообщения и номер задачи;
 * 3) выключение фичефлага `tasks` (I10) полностью скрывает сообщения и ссылки задач в поиске;
 * 4) перевод проекта `open → secret` чистит `file_text_pages` вложений БЗ и удаляет чанки;
 * 5) `TEXT_PURGED`, удаление не-якорного `M3` в эпизоде и `search_tombstones` не оставляют утечек/воскрешений.
 */
describe('Волна 4B: изоляция секретных проектов, ADR-0050, I10 и гонки search (#1709)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let search: SearchService;
  let index: SearchIndexService;
  let indexRepo: SearchIndexRepository;
  let chunksRepo: SearchChunksRepository;
  let runner: SearchIndexRunner;
  let kbPrivacyHandler: KbProjectPrivacyHandler;
  let taskChat: TaskChatService;
  let flags: FeatureFlagService;
  let fileAccess: FileAccessRegistry;

  let member: AuthUser;
  let outsider: AuthUser;

  const ids = {
    projectType: randomUUID(),
    secretProject: randomUUID(),
    flipProject: randomUUID(),
    secretTask: randomUUID(),
    openTask: randomUUID(),
    secretTaskConv: randomUUID(),
    openTaskConv: randomUUID(),
    secretMsg: randomUUID(),
    openTaskMsg: randomUUID(),
    kbSpace: randomUUID(),
    kbPage: randomUUID(),
    kbFile: randomUUID(),
    epConv: randomUUID(),
    epM1: randomUUID(),
    epM2: randomUUID(),
    epM3: randomUUID(),
    epFile: randomUUID(),
    tombTask: randomUUID(),
  };

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '2';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();

    prisma = module.get(PrismaService);
    search = module.get(SearchService);
    index = module.get(SearchIndexService);
    indexRepo = module.get(SearchIndexRepository);
    chunksRepo = module.get(SearchChunksRepository);
    runner = module.get(SearchIndexRunner);
    kbPrivacyHandler = module.get(KbProjectPrivacyHandler);
    fileAccess = module.get(FileAccessRegistry);
    taskChat = module.get(TaskChatService);
    flags = module.get(FeatureFlagService);

    for (const flag of ['tasks', 'projects', 'correspondence', 'chat', 'crm', 'kb']) {
      await flags.setEnabled(flag, true);
    }

    const mkUser = async (name: string) =>
      prisma.user.create({
        data: {
          email: `w4b-${RUN}-${name}@example.test`,
          passwordHash: 'x',
          lastName: name,
          firstName: 'Тест',
          displayName: `${name} ${RUN}`,
        },
        select: { id: true, email: true, displayName: true },
      });
    const [uMember, uOutsider] = await Promise.all([mkUser('member'), mkUser('outsider')]);
    member = { ...uMember, permissions: [Permission.DIRECTORY_READ] };
    outsider = { ...uOutsider, permissions: [Permission.TASK_VIEW_ALL, Permission.DIRECTORY_READ] };

    await prisma.projectType.create({
      data: {
        id: ids.projectType,
        name: `Тип4B ${RUN}`,
        workflowId: '51000000-0000-4000-8000-000000000001',
      },
    });
    await prisma.project.createMany({
      data: [
        {
          id: ids.secretProject,
          name: `Секретный ${TOKEN}`,
          typeId: ids.projectType,
          workflowId: '51000000-0000-4000-8000-000000000001',
          stageId: '51000000-0000-4000-8100-000000000001',
          managerId: member.id,
          creatorId: member.id,
          visibility: 'secret',
        },
        {
          id: ids.flipProject,
          name: `Конвертируемый ${TOKEN}`,
          typeId: ids.projectType,
          workflowId: '51000000-0000-4000-8000-000000000001',
          stageId: '51000000-0000-4000-8100-000000000001',
          managerId: member.id,
          creatorId: member.id,
          visibility: 'open',
        },
      ],
    });
    await prisma.projectParticipant.create({
      data: { projectId: ids.secretProject, userId: member.id, source: 'manager' },
    });

    const taskCommon = {
      typeId: randomUUID(),
      workflowId: randomUUID(),
      stageId: randomUUID(),
      systemState: 'open',
      stageOrder: 'a0',
    };
    await prisma.task.createMany({
      data: [
        {
          ...taskCommon,
          id: ids.secretTask,
          title: `Задача секретного контура ${TOKEN}`,
          description: `Детали задачи ${TOKEN}`,
          creatorId: member.id,
          assigneeId: member.id,
          projectId: ids.secretProject,
          confidential: false,
        },
        {
          ...taskCommon,
          id: ids.openTask,
          title: `Открытая задача I10 ${TOKEN}`,
          description: `Текст открытой задачи ${TOKEN}`,
          creatorId: member.id,
          assigneeId: outsider.id,
          projectId: null,
          confidential: false,
        },
      ],
    });

    // Беседы задач: для секретного проекта специально оставляем `outsider` в `conversation_members`,
    // чтобы проверить защиту на чтении (`readableConversationIds`) ДО и ПОСЛЕ `syncByProject`.
    await prisma.conversation.createMany({
      data: [
        {
          id: ids.secretTaskConv,
          type: 'task',
          taskId: ids.secretTask,
          projectId: ids.secretProject,
          permissions: {},
          createdBy: member.id,
        },
        {
          id: ids.openTaskConv,
          type: 'task',
          taskId: ids.openTask,
          projectId: null,
          permissions: {},
          createdBy: member.id,
        },
        {
          id: ids.epConv,
          type: 'group',
          title: `Группа эпизода ${RUN}`,
          permissions: {},
          createdBy: member.id,
        },
      ],
    });
    await prisma.conversationMember.createMany({
      data: [
        { conversationId: ids.secretTaskConv, userId: member.id, role: 'owner' },
        { conversationId: ids.secretTaskConv, userId: outsider.id, role: 'member' },
        { conversationId: ids.openTaskConv, userId: member.id, role: 'owner' },
        { conversationId: ids.openTaskConv, userId: outsider.id, role: 'member' },
        { conversationId: ids.epConv, userId: member.id, role: 'owner' },
      ],
    });
    await prisma.message.createMany({
      data: [
        {
          id: ids.secretMsg,
          conversationId: ids.secretTaskConv,
          seq: 1n,
          authorId: member.id,
          clientMessageId: randomUUID(),
          text: `Секретная переписка задачи ${TOKEN} альфа`,
        },
        {
          id: ids.openTaskMsg,
          conversationId: ids.openTaskConv,
          seq: 1n,
          authorId: member.id,
          clientMessageId: randomUUID(),
          text: `Сообщение задачи для флага I10 ${TOKEN} бета`,
        },
        {
          id: ids.epM1,
          conversationId: ids.epConv,
          seq: 1n,
          authorId: member.id,
          clientMessageId: randomUUID(),
          text: `Эпизод первое сообщение ${TOKEN}`,
        },
        {
          id: ids.epM2,
          conversationId: ids.epConv,
          seq: 2n,
          authorId: member.id,
          clientMessageId: randomUUID(),
          text: `Эпизод второе сообщение ${TOKEN}`,
        },
        {
          id: ids.epM3,
          conversationId: ids.epConv,
          seq: 3n,
          authorId: member.id,
          clientMessageId: randomUUID(),
          text: `Эпизод удаляемое третье сообщение ${TOKEN}`,
        },
      ],
    });

    // Проектная БЗ на `flipProject` (сначала `open`) с файлом и готовыми `file_text_pages`.
    await prisma.fileObject.createMany({
      data: [
        {
          id: ids.kbFile,
          ownerId: member.id,
          bucket: 'nodus-files',
          key: `test/${ids.kbFile}`,
          version: 1,
          name: `чертеж-${RUN}.pdf`,
          mime: 'application/pdf',
          size: 1024,
          scanStatus: 'clean',
        },
        {
          id: ids.epFile,
          ownerId: member.id,
          bucket: 'nodus-files',
          key: `test/${ids.epFile}`,
          version: 1,
          name: `смета-${RUN}.pdf`,
          mime: 'application/pdf',
          size: 1024,
          scanStatus: 'clean',
        },
      ],
    });
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO file_text_pages (file_id, version, page, text, source, ocr_status)
      VALUES
        (${ids.kbFile}::uuid, 1, 1, ${`Секретный скан БЗ ${TOKEN}`}, 'ocr', 'ready'),
        (${ids.epFile}::uuid, 1, 1, ${`Текст вложения эпизода ${TOKEN}`}, 'ocr', 'ready')
    `);
    await prisma.kbSpace.create({
      data: {
        id: ids.kbSpace,
        kind: 'project',
        projectId: ids.flipProject,
        name: `БЗ проекта ${RUN}`,
        slug: `kb-w4b-${RUN}`,
        createdById: member.id,
      },
    });
    await prisma.kbPage.create({
      data: {
        id: ids.kbPage,
        spaceId: ids.kbSpace,
        kind: 'page',
        title: `Регламент объекта ${TOKEN}`,
        contentMarkdown: `Содержимое регламента ${TOKEN}`,
        contentSha: 'a'.repeat(64),
        status: 'published',
        authorId: member.id,
        updatedById: member.id,
      },
    });
    await prisma.kbPageFile.create({
      data: { pageId: ids.kbPage, fileId: ids.kbFile, uploadedById: member.id },
    });

    await index.indexIds('task', [ids.secretTask, ids.openTask]);
    await index.indexIds('message', [ids.secretMsg, ids.openTaskMsg, ids.epM1, ids.epM2, ids.epM3]);
    await index.indexIds('kb_page', [ids.kbPage]);
  }, 90_000);

  afterAll(async () => {
    if (!prisma) return;
    await flags.setEnabled('tasks', true);
    const allSourceIds = [
      ids.secretTask,
      ids.openTask,
      ids.secretMsg,
      ids.openTaskMsg,
      ids.epM1,
      ids.epM2,
      ids.epM3,
      ids.kbPage,
      ids.tombTask,
      ids.secretProject,
      ids.flipProject,
    ];
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM search_chunks WHERE source_id = ANY(${allSourceIds}::uuid[])`,
    );
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM search_documents WHERE source_id = ANY(${allSourceIds}::uuid[])`,
    );
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM search_tombstones WHERE source_id = ANY(${allSourceIds}::uuid[])`,
    );
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM file_text_pages WHERE file_id = ANY(${[ids.kbFile, ids.epFile]}::uuid[])`,
    );
    await prisma.kbPageFile.deleteMany({ where: { pageId: ids.kbPage } });
    await prisma.kbPage.deleteMany({ where: { id: ids.kbPage } });
    await prisma.kbSpace.deleteMany({ where: { id: ids.kbSpace } });
    await prisma.fileObject.deleteMany({ where: { id: { in: [ids.kbFile, ids.epFile] } } });
    await prisma.message.deleteMany({
      where: { conversationId: { in: [ids.secretTaskConv, ids.openTaskConv, ids.epConv] } },
    });
    await prisma.conversationMember.deleteMany({
      where: { conversationId: { in: [ids.secretTaskConv, ids.openTaskConv, ids.epConv] } },
    });
    await prisma.conversation.deleteMany({
      where: { id: { in: [ids.secretTaskConv, ids.openTaskConv, ids.epConv] } },
    });
    await prisma.task.deleteMany({ where: { id: { in: [ids.secretTask, ids.openTask] } } });
    await prisma.projectParticipant.deleteMany({
      where: { projectId: { in: [ids.secretProject, ids.flipProject] } },
    });
    await prisma.project.deleteMany({
      where: { id: { in: [ids.secretProject, ids.flipProject] } },
    });
    await prisma.projectType.deleteMany({ where: { id: ids.projectType } });
    await prisma.user.deleteMany({ where: { id: { in: [member.id, outsider.id] } } });
    await module.close();
  }, 60_000);

  it('1) участник секретного проекта видит задачу в instant, но не в excludeConfidential=true и не в search_chunks (W11-01)', async () => {
    const instantRes = await search.search(
      member,
      searchRequestSchema.parse({ q: TOKEN, types: ['task'], mode: 'instant' }),
    );
    expect(instantRes.items.some((i) => i.id === ids.secretTask)).toBe(true);

    const aiRes = await search.search(
      member,
      searchRequestSchema.parse({
        q: TOKEN,
        types: ['task'],
        mode: 'instant',
        excludeConfidential: 'true',
      }),
    );
    expect(aiRes.items.some((i) => i.id === ids.secretTask)).toBe(false);

    // Прямая попытка записать чанк для задачи секретного проекта (`ai_excluded = true`) откатывается DB-замком.
    const syncRes = await chunksRepo.syncSourceChunks(
      [
        {
          sourceType: 'task',
          sourceId: ids.secretTask,
          fileId: null,
          chunkIndex: 0,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[Задача]',
          content: 'Секретный текст',
          contentSha256: computeChunkSha256('[Задача]', 'Секретный текст'),
          embeddingInput: 'Секретный текст',
          embeddingModel: 'test-model',
          embedding: unitVec(1),
        },
      ],
      [],
    );
    expect(syncRes.skippedConfidential).toBe(1);
    expect(syncRes.inserted).toBe(0);
  });

  it('2) исключённый сотрудник не видит чат задачи секретного проекта в поиске и удаляется при syncByProject (W11-02)', async () => {
    const outsiderRes = await search.search(
      outsider,
      searchRequestSchema.parse({ q: 'альфа', types: ['message'], mode: 'instant' }),
    );
    expect(outsiderRes.items.some((i) => i.id === ids.secretMsg)).toBe(false);

    // Полная пересинхронизация бесед задач проекта физически удаляет outsider из conversation_members.
    await taskChat.syncByProject(ids.secretProject, member.id);
    const remaining = await prisma.conversationMember.findMany({
      where: { conversationId: ids.secretTaskConv },
      select: { userId: true },
    });
    expect(remaining.map((r) => r.userId)).toEqual([member.id]);
  });

  it('3) выключенный фичефлаг tasks (I10) скрывает сообщения и номера задач в поиске (W11-02)', async () => {
    const enabledRes = await search.search(
      outsider,
      searchRequestSchema.parse({ q: 'бета', types: ['message'], mode: 'instant' }),
    );
    expect(enabledRes.items.some((i) => i.id === ids.openTaskMsg)).toBe(true);

    await flags.setEnabled('tasks', false);
    try {
      const disabledRes = await search.search(
        outsider,
        searchRequestSchema.parse({ q: 'бета', types: ['message'], mode: 'instant' }),
      );
      expect(disabledRes.items.some((i) => i.id === ids.openTaskMsg)).toBe(false);
    } finally {
      await flags.setEnabled('tasks', true);
    }
  });

  it('4) перевод проекта open → secret чистит file_text_pages БЗ и удаляет чанки kb_page (W11-01 + W11-03)', async () => {
    // Сначала (пока проект `open`) проверяем DI `KbFileAccessContributor`: файл открытой проектной БЗ
    // НЕ запрещён для OCR/поиска (`isTextDenied === false`), а `attachment_file_ids` его содержит.
    expect(await fileAccess.isTextDenied(ids.kbFile)).toBe(false);
    const openDocRow = await prisma.$queryRaw<{ attachment_file_ids: string[] }[]>(
      Prisma.sql`SELECT attachment_file_ids FROM search_documents WHERE source_type = 'kb_page' AND source_id = ${ids.kbPage}::uuid`,
    );
    expect(openDocRow[0]?.attachment_file_ids).toContain(ids.kbFile);

    // Вставляем чанк БЗ и убеждаемся, что `file_text_pages` существует.
    const insertRes = await chunksRepo.syncSourceChunks(
      [
        {
          sourceType: 'kb_page',
          sourceId: ids.kbPage,
          fileId: null,
          chunkIndex: 0,
          page: null,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[БЗ]',
          content: 'Открытый регламент',
          contentSha256: computeChunkSha256('[БЗ]', 'Открытый регламент'),
          embeddingInput: 'Открытый регламент',
          embeddingModel: 'test-model',
          embedding: unitVec(2),
        },
      ],
      [],
    );
    expect(insertRes.inserted).toBe(1);

    await prisma.project.update({
      where: { id: ids.flipProject },
      data: { visibility: 'secret' },
    });
    const event = {
      type: PROJECT_EVENTS.UPDATED,
      payload: { projectId: ids.flipProject, fields: ['visibility'], visibility: 'secret' },
    };
    await kbPrivacyHandler.handle(event as never);
    await runner.run(event as never);

    const remainingPages = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM file_text_pages WHERE file_id = ${ids.kbFile}::uuid`,
    );
    expect(remainingPages[0]?.cnt).toBe(0);

    const remainingChunks = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM search_chunks WHERE source_type = 'kb_page' AND source_id = ${ids.kbPage}::uuid`,
    );
    expect(remainingChunks[0]?.cnt).toBe(0);

    const docRow = await prisma.$queryRaw<{ confidential: boolean; ai_excluded: boolean }[]>(
      Prisma.sql`SELECT confidential, ai_excluded FROM search_documents WHERE source_type = 'kb_page' AND source_id = ${ids.kbPage}::uuid`,
    );
    expect(docRow[0]).toEqual({ confidential: true, ai_excluded: true });
    expect(await fileAccess.isTextDenied(ids.kbFile)).toBe(true);
  });

  it('6) архивация и восстановление БЗ (SPACE_ARCHIVED → SPACE_RESTORED) возвращает статьи без блокировки search_tombstones', async () => {
    await prisma.kbSpace.update({
      where: { id: ids.kbSpace },
      data: { archivedAt: new Date() },
    });
    await runner.run({
      type: KB_EVENTS.SPACE_ARCHIVED,
      payload: { spaceId: ids.kbSpace },
    } as never);
    const afterArchive = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM search_documents WHERE source_type = 'kb_page' AND source_id = ${ids.kbPage}::uuid`,
    );
    expect(afterArchive[0]?.cnt).toBe(0);

    await prisma.kbSpace.update({
      where: { id: ids.kbSpace },
      data: { archivedAt: null },
    });
    await runner.run({
      type: KB_EVENTS.SPACE_RESTORED,
      payload: { spaceId: ids.kbSpace },
    } as never);
    const afterRestore = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM search_documents WHERE source_type = 'kb_page' AND source_id = ${ids.kbPage}::uuid`,
    );
    expect(afterRestore[0]?.cnt).toBe(1);
  });

  it('5) TEXT_PURGED, удаление не-якорного M3 в эпизоде и search_tombstones блокируют гонки (W11-05..W11-07)', async () => {
    // 5a) Удаление не-якорного M3 из search_documents не даёт записать эпизодный чанк с clusterMessageIds=[M1,M2,M3].
    await indexRepo.remove('message', ids.epM3, new Date(Date.now() + 60_000));
    await expect(
      chunksRepo.syncSourceChunks(
        [
          {
            sourceType: 'message',
            sourceId: ids.epM1,
            fileId: null,
            chunkIndex: 0,
            page: null,
            headingSlug: null,
            headingPath: null,
            contextPrefix: '[Чат]',
            content: 'Эпизод с удалённым M3',
            contentSha256: computeChunkSha256('[Чат]', 'Эпизод с удалённым M3'),
            embeddingInput: 'Эпизод с удалённым M3',
            embeddingModel: 'test-model',
            embedding: unitVec(3),
            clusterMessageIds: [ids.epM1, ids.epM2, ids.epM3],
            conversationId: ids.epConv,
          },
        ],
        [],
      ),
    ).rejects.toThrow(/projection lag/i);

    const epChunks = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM search_chunks WHERE source_type = 'message' AND source_id = ${ids.epM1}::uuid`,
    );
    expect(epChunks[0]?.cnt).toBe(0);

    // 5b) DB-гарда вложений (`file_text_pages` удалён через TEXT_PURGED) блокирует вставку чанка с `fileId`.
    await prisma.$executeRaw(Prisma.sql`
      UPDATE search_documents
      SET attachment_file_ids = ARRAY[${ids.epFile}::uuid]
      WHERE source_type = 'message' AND source_id = ${ids.epM1}::uuid
    `);
    await prisma.$executeRaw(
      Prisma.sql`DELETE FROM file_text_pages WHERE file_id = ${ids.epFile}::uuid`,
    );
    const staleFileSync = await chunksRepo.syncSourceChunks(
      [
        {
          sourceType: 'message',
          sourceId: ids.epM1,
          fileId: ids.epFile,
          chunkIndex: 0,
          page: 1,
          headingSlug: null,
          headingPath: null,
          contextPrefix: '[Файл]',
          content: 'Текст очищенного файла',
          contentSha256: computeChunkSha256('[Файл]', 'Текст очищенного файла'),
          embeddingInput: 'Текст очищенного файла',
          embeddingModel: 'test-model',
          embedding: unitVec(4),
        },
      ],
      [],
    );
    expect(staleFileSync.inserted).toBe(0);
    expect(staleFileSync.skippedStaleAttachments).toBeGreaterThan(0);

    // 5c) `search_tombstones`: устаревший снимок `apply` не воскрешает удалённый документ (W11-07).
    const tDeleted = new Date('2026-12-21T12:00:00.000Z');
    const tStale = new Date('2026-12-21T11:59:00.000Z');
    await indexRepo.remove('task', ids.tombTask, tDeleted);
    await indexRepo.apply([
      {
        type: 'task',
        id: ids.tombTask,
        title: 'Устаревший снимок задачи',
        body: 'Не должен воскреситься',
        keywords: '',
        projectId: null,
        conversationId: null,
        counterpartyId: null,
        authorId: member.id,
        participantIds: [member.id],
        confidential: false,
        registered: true,
        aclKind: 'task',
        payload: {},
        sourceCreatedAt: tStale,
        sourceUpdatedAt: tStale,
      },
    ]);
    const resurrected = await prisma.$queryRaw<{ cnt: number }[]>(
      Prisma.sql`SELECT count(*)::int AS cnt FROM search_documents WHERE source_type = 'task' AND source_id = ${ids.tombTask}::uuid`,
    );
    expect(resurrected[0]?.cnt).toBe(0);
  });
});
