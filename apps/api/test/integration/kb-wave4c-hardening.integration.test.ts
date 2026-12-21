import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { Test, type TestingModule } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { AppModule } from '../../src/app.module.js';
import { PrismaService } from '../../src/core/database/prisma.service.js';
import { FeatureFlagService } from '../../src/core/feature-flags/feature-flag.service.js';
import { Prisma } from '../../src/generated/prisma/client.js';
import { KbDashboardProvider } from '../../src/modules/kb/dashboard/kb-dashboard.provider.js';
import { KbFilesService } from '../../src/modules/kb/kb-files.service.js';
import { KbPagesService } from '../../src/modules/kb/kb-pages.service.js';
import { ensureTestDatabase } from './test-db.js';

const RUN = randomUUID().slice(0, 8);

/**
 * Интеграционный контур PR 4C (#1709) на реальной PostgreSQL:
 * 1) W11-10: SQL CHECK запрещает `read_mode = 'restricted' AND edit_mode = 'all'` в `kb_spaces`;
 * 2) W11-11: `KbDashboardProvider.rbacSql()` скрывает от читателя опубликованные статьи под черновым предком;
 * 3) W11-12: `restorePage` отвергает черновик (409), а `deleteFile` атомарно переводит эксклюзивный файл
 *    в корзину `file_objects.deleted_at` и сохраняет живым файл с другой привязкой.
 */
describe('Волна 4C: SQL CHECK, предки BI и атомарные мутации KB (#1709)', () => {
  let module: TestingModule;
  let prisma: PrismaService;
  let flags: FeatureFlagService;
  let dashboard: KbDashboardProvider;
  let kbPages: KbPagesService;
  let kbFiles: KbFilesService;

  const userIds: string[] = [];
  const spaceIds: string[] = [];
  const fileIds: string[] = [];

  let editorUser: AuthUser;
  let readerUser: AuthUser;

  async function createUser(tag: string, permissions: Permission[]): Promise<AuthUser> {
    const id = randomUUID();
    userIds.push(id);
    await prisma.user.create({
      data: {
        id,
        email: `kb4c-${tag}-${RUN}@nodus.test`,
        passwordHash: 'not-used-in-service-test',
        firstName: 'Тест',
        lastName: tag,
        displayName: `Тест ${tag}`,
        status: 'active',
      },
    });
    return {
      id,
      email: `kb4c-${tag}-${RUN}@nodus.test`,
      displayName: `Тест ${tag}`,
      roleIds: [],
      permissions,
    } as AuthUser;
  }

  beforeAll(async () => {
    process.env.DATABASE_POOL_MAX = '5';
    const testUrl = await ensureTestDatabase(process.cwd());
    process.env.DATABASE_URL = testUrl;
    module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await module.init();
    prisma = module.get(PrismaService);
    flags = module.get(FeatureFlagService);
    dashboard = module.get(KbDashboardProvider);
    kbPages = module.get(KbPagesService);
    kbFiles = module.get(KbFilesService);
    await flags.setEnabled('kb', true);

    editorUser = await createUser('editor', [Permission.KB_MANAGE_ALL, Permission.KB_SPACE_CREATE]);
    readerUser = await createUser('reader', []);
  }, 60_000);

  afterAll(async () => {
    if (spaceIds.length > 0) {
      await prisma.kbSpace.deleteMany({ where: { id: { in: spaceIds } } });
    }
    if (fileIds.length > 0) {
      await prisma.fileObject.deleteMany({ where: { id: { in: fileIds } } });
    }
    if (userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }
    await module?.close();
  });

  it('W11-10: SQL CHECK отвергает read_mode=restricted + edit_mode=all на уровне PostgreSQL', async () => {
    const badSpaceId = randomUUID();
    await expect(
      prisma.$executeRaw(Prisma.sql`
        INSERT INTO "kb_spaces" (
          "id", "kind", "name", "slug", "read_mode", "edit_mode", "created_by_id", "updated_at"
        ) VALUES (
          ${badSpaceId}::uuid, 'corporate', 'Bad Space', ${`bad-${RUN}`},
          'restricted', 'all', ${editorUser.id}::uuid, NOW()
        )
      `),
    ).rejects.toThrow(/kb_spaces_restricted_read_no_edit_all_chk|23514/);
  });

  it('W11-11: KbDashboardProvider скрывает опубликованную статью под черновым предком для читателя без canEdit', async () => {
    const spaceId = randomUUID();
    spaceIds.push(spaceId);
    await prisma.kbSpace.create({
      data: {
        id: spaceId,
        kind: 'corporate',
        name: `Open BI ${RUN}`,
        slug: `open-bi-${RUN}`,
        readMode: 'all',
        editMode: 'restricted',
        curatorId: editorUser.id,
        createdById: editorUser.id,
      },
    });

    const draftParent = await kbPages.createPage(editorUser, spaceId, {
      kind: 'page',
      title: `Черновик-родитель ${RUN}`,
      contentMarkdown: 'Скрытый родитель',
      status: 'draft',
      isPinned: false,
    });
    const childPublished = await kbPages.createPage(editorUser, spaceId, {
      parentId: draftParent.id,
      kind: 'page',
      title: `Статья под черновиком ${RUN}`,
      contentMarkdown: 'Опубликованный потомок',
      status: 'published',
      isPinned: false,
    });
    const rootPublished = await kbPages.createPage(editorUser, spaceId, {
      kind: 'page',
      title: `Корневая статья ${RUN}`,
      contentMarkdown: 'Видима всем',
      status: 'published',
      isPinned: false,
    });

    const drillBody = {
      query: {
        kind: 'kpi' as const,
        source: 'kb' as const,
        metric: 'kb_pages_by_status' as const,
        period: 'all' as const,
        builderQuery: {
          entity: 'kb_pages' as const,
          measures: [{ fn: 'count' as const }],
          where: [],
          sortBy: 'value_desc' as const,
          limit: 100,
        },
      },
      limit: 100,
    };

    const readerDrill = await dashboard.drillDown(drillBody, readerUser);
    const readerIds = readerDrill.items.map((item) => item.id);
    expect(readerIds).toContain(rootPublished.id);
    expect(readerIds).not.toContain(draftParent.id);
    expect(readerIds).not.toContain(childPublished.id);

    const editorDrill = await dashboard.drillDown(drillBody, editorUser);
    const editorIds = editorDrill.items.map((item) => item.id);
    expect(editorIds).toContain(rootPublished.id);
    expect(editorIds).toContain(childPublished.id);
  });

  it('W11-12: restorePage отвергает draft (409), а deleteFile атомарно переносит эксклюзивный файл в корзину', async () => {
    const spaceId = randomUUID();
    spaceIds.push(spaceId);
    await prisma.kbSpace.create({
      data: {
        id: spaceId,
        kind: 'corporate',
        name: `Files Space ${RUN}`,
        slug: `files-space-${RUN}`,
        readMode: 'all',
        editMode: 'restricted',
        curatorId: editorUser.id,
        createdById: editorUser.id,
      },
    });

    const draftPage = await kbPages.createPage(editorUser, spaceId, {
      kind: 'page',
      title: `Черновик ${RUN}`,
      contentMarkdown: 'Текст',
      status: 'draft',
      isPinned: false,
    });
    const otherPage = await kbPages.createPage(editorUser, spaceId, {
      kind: 'page',
      title: `Соседняя ${RUN}`,
      contentMarkdown: 'Текст 2',
      status: 'published',
      isPinned: false,
    });

    // Нельзя опубликовать черновик через /restore.
    await expect(kbPages.restorePage(editorUser, draftPage.id)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });

    // Эксклюзивный файл при deleteFile переходит в корзину `deleted_at IS NOT NULL` в одной транзакции.
    const uploaded1 = await kbFiles.uploadFile(
      editorUser,
      draftPage.id,
      { name: 'only-one.txt', mime: 'text/plain', size: 5 },
      Readable.from([Buffer.from('hello')]),
    );
    fileIds.push(uploaded1.fileId);

    await kbFiles.deleteFile(editorUser, draftPage.id, uploaded1.fileId);
    const fileRow1 = await prisma.fileObject.findUnique({
      where: { id: uploaded1.fileId },
      select: { deletedAt: true },
    });
    expect(fileRow1?.deletedAt).not.toBeNull();

    // Разделяемый файл (привязан ещё к otherPage) остаётся живым (`deletedAt === null`).
    const uploaded2 = await kbFiles.uploadFile(
      editorUser,
      draftPage.id,
      { name: 'shared.txt', mime: 'text/plain', size: 6 },
      Readable.from([Buffer.from('shared')]),
    );
    fileIds.push(uploaded2.fileId);
    await prisma.kbPageFile.create({
      data: { pageId: otherPage.id, fileId: uploaded2.fileId, uploadedById: editorUser.id },
    });

    await kbFiles.deleteFile(editorUser, draftPage.id, uploaded2.fileId);
    const fileRow2 = await prisma.fileObject.findUnique({
      where: { id: uploaded2.fileId },
      select: { deletedAt: true },
    });
    expect(fileRow2?.deletedAt).toBeNull();
  });
});
