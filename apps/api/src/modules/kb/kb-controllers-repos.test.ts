import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { KbAccessRepository } from './kb-access.repository.js';
import { KbFilesController } from './kb-files.controller.js';
import { KbPagesController } from './kb-pages.controller.js';
import { KbPagesRepository } from './kb-pages.repository.js';
import { KbSpacesController } from './kb-spaces.controller.js';
import { KbSpacesRepository } from './kb-spaces.repository.js';

/**
 * Юнит-тесты контроллеров и репозиториев модуля «База знаний» (#1208):
 * проверка делегирования маршрутов, обработки multipart-загрузки и Prisma-запросов.
 */
describe('Контроллеры и репозитории модуля kb', () => {
  const user = { id: '00000000-0000-4000-8000-000000000001', permissions: [] } as never;
  const spaceId = '00000000-0000-4000-8000-00000000b001';
  const pageId = '00000000-0000-4000-8000-00000000b101';
  const projectId = '00000000-0000-4000-8000-00000000c001';
  const fileId = '00000000-0000-4000-8000-00000000f001';

  it('KbSpacesController делегирует все 9 маршрутов сервисам spaces и projectLinks', async () => {
    const spaces = {
      listSpaces: vi.fn().mockResolvedValue({ items: [] }),
      createSpace: vi.fn().mockResolvedValue({ id: spaceId }),
      getSpace: vi.fn().mockResolvedValue({ id: spaceId }),
      updateSpace: vi.fn().mockResolvedValue({ id: spaceId }),
      replaceAccess: vi.fn().mockResolvedValue({ id: spaceId }),
      archiveSpace: vi.fn().mockResolvedValue({ id: spaceId }),
      restoreSpace: vi.fn().mockResolvedValue({ id: spaceId }),
    };
    const projectLinks = {
      getProjectKnowledge: vi.fn().mockResolvedValue({ projectId }),
      linkProjectSpace: vi.fn().mockResolvedValue({ projectId }),
      unlinkProjectSpace: vi.fn().mockResolvedValue(undefined),
    };
    const ctrl = new KbSpacesController(spaces as never, projectLinks as never);

    await ctrl.listSpaces(user, { includeArchived: false });
    await ctrl.createSpace(user, { kind: 'corporate', name: 'БЗ' } as never);
    await ctrl.getSpace(user, spaceId);
    await ctrl.updateSpace(user, spaceId, { name: 'БЗ 2' });
    await ctrl.replaceAccess(user, spaceId, { readMode: 'all', editMode: 'restricted', rules: [] });
    await ctrl.archiveSpace(user, spaceId);
    await ctrl.restoreSpace(user, spaceId);
    await ctrl.getProjectKnowledge(user, projectId);
    await ctrl.linkProjectSpace(user, projectId, { spaceId });
    await ctrl.unlinkProjectSpace(user, projectId, spaceId);

    expect(spaces.listSpaces).toHaveBeenCalledTimes(1);
    expect(projectLinks.unlinkProjectSpace).toHaveBeenCalledWith(user, projectId, spaceId);
  });

  it('KbPagesController делегирует все 12 маршрутов дерева, страниц и ревизий', async () => {
    const pages = {
      getTree: vi.fn().mockResolvedValue({ spaceId, items: [] }),
      searchInSpace: vi.fn().mockResolvedValue({ items: [] }),
      createPage: vi.fn().mockResolvedValue({ id: pageId }),
      getPage: vi.fn().mockResolvedValue({ id: pageId }),
      updatePage: vi.fn().mockResolvedValue({ id: pageId }),
      archivePage: vi.fn().mockResolvedValue({ id: pageId }),
      restorePage: vi.fn().mockResolvedValue({ id: pageId }),
      deletePage: vi.fn().mockResolvedValue(undefined),
    };
    const tree = {
      movePage: vi.fn().mockResolvedValue({ spaceId, items: [] }),
      listRevisions: vi.fn().mockResolvedValue({ items: [] }),
      getRevision: vi.fn().mockResolvedValue({ version: 1 }),
      restoreRevision: vi.fn().mockResolvedValue({ id: pageId }),
      searchInSpace: vi.fn().mockResolvedValue({ items: [] }),
    };
    const ctrl = new KbPagesController(pages as never, tree as never);

    await ctrl.getTree(user, spaceId, { includeArchived: false });
    await ctrl.searchInSpace(user, spaceId, { q: 'тест', limit: 10 });
    await ctrl.createPage(user, spaceId, { kind: 'page', title: 'А' } as never);
    await ctrl.getPage(user, pageId);
    await ctrl.updatePage(user, pageId, { title: 'Б' });
    await ctrl.movePage(user, pageId, { parentId: null, position: 0 });
    await ctrl.archivePage(user, pageId);
    await ctrl.restorePage(user, pageId);
    await ctrl.deletePage(user, pageId);
    await ctrl.listRevisions(user, pageId);
    await ctrl.getRevision(user, pageId, 1);
    await ctrl.restoreRevision(user, pageId, 1, { expectedVersion: 2 });

    expect(pages.deletePage).toHaveBeenCalledWith(user, pageId);
    expect(tree.restoreRevision).toHaveBeenCalledWith(user, pageId, 1, 2);
  });

  it('KbFilesController парсит multipart size-до-file, сбрасывает стрим при ошибке и удаляет файл', async () => {
    const files = {
      uploadFile: vi.fn().mockResolvedValue({ fileId }),
      deleteFile: vi.fn().mockResolvedValue(undefined),
    };
    const ctrl = new KbFilesController(files as never);

    const okStream = Readable.from(['hello']);
    const reqOk = {
      parts: async function* () {
        yield { type: 'field', fieldname: 'size', value: '5' };
        yield { type: 'file', filename: 'doc.txt', mimetype: 'text/plain', file: okStream };
      },
    };
    await expect(ctrl.upload(user, pageId, reqOk as never)).resolves.toEqual({ fileId });

    // Отсутствует size → 400 VALIDATION_FAILED + stream.resume()
    const badStream = Object.assign(Readable.from(['x']), { resume: vi.fn() });
    const reqNoSize = {
      parts: async function* () {
        yield { type: 'file', filename: 'x.txt', mimetype: 'text/plain', file: badStream };
      },
    };
    await expect(ctrl.upload(user, pageId, reqNoSize as never)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    expect(badStream.resume).toHaveBeenCalled();

    // Превышение лимита multipart (произвольная ошибка парсера) → 413 KB_FILE_TOO_LARGE
    const reqOverflow = {
      parts: () => ({
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            throw new Error('Request file too large');
          },
        }),
      }),
    };
    await expect(ctrl.upload(user, pageId, reqOverflow as never)).rejects.toMatchObject({
      code: ErrorCode.KB_FILE_TOO_LARGE,
    });

    // Отсутствие файловой части → 400 VALIDATION_FAILED
    const reqNoFile = {
      parts: async function* () {
        yield { type: 'field', fieldname: 'size', value: '10' };
      },
    };
    await expect(ctrl.upload(user, pageId, reqNoFile as never)).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    await ctrl.remove(user, pageId, fileId);
    expect(files.deleteFile).toHaveBeenCalledWith(user, pageId, fileId);
  });

  it('KbSpacesRepository, KbPagesRepository и KbAccessRepository вызывают корректные Prisma-методы', async () => {
    const tx = {
      $executeRaw: vi.fn().mockResolvedValue(1),
      $queryRaw: vi
        .fn()
        .mockResolvedValue([
          { id: pageId, version: 1, updated_by_id: spaceId, updated_at: new Date() },
        ]),
      kbSpace: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue({ id: spaceId }),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ id: spaceId }),
        update: vi.fn().mockResolvedValue({ id: spaceId }),
      },
      kbSpaceAccess: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      kbProjectLink: {
        findMany: vi.fn().mockResolvedValue([{ space: { id: spaceId } }]),
        upsert: vi.fn().mockResolvedValue({}),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      kbPage: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([{ id: pageId }]),
        count: vi.fn().mockResolvedValue(1),
        groupBy: vi.fn().mockResolvedValue([{ spaceId, _count: { _all: 3 } }]),
        create: vi.fn().mockResolvedValue({ id: pageId }),
        update: vi.fn().mockResolvedValue({ id: pageId }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        delete: vi.fn().mockResolvedValue({ id: pageId }),
      },
      kbPageRevision: {
        create: vi.fn().mockResolvedValue({}),
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
      },
      kbPageFile: {
        findMany: vi.fn().mockResolvedValue([
          {
            fileId,
            page: { id: pageId, status: 'published', authorId: spaceId, space: { id: spaceId } },
          },
        ]),
        count: vi.fn().mockResolvedValue(1),
        create: vi.fn().mockResolvedValue({ createdAt: new Date() }),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const spacesRepo = new KbSpacesRepository(tx as never);
    await spacesRepo.list({ kind: 'corporate', includeArchived: false });
    await spacesRepo.findById(spaceId);
    await spacesRepo.findByProjectId(projectId);
    expect(await spacesRepo.slugExists('slug', tx as never)).toBe(true);
    expect(await spacesRepo.lockSpace(tx as never, spaceId)).toBe(true);
    await spacesRepo.create(tx as never, {
      kind: 'corporate',
      projectId: null,
      name: 'БЗ',
      slug: 'bz',
      description: '',
      icon: 'book-open',
      tone: 1,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      curatorId: null,
      createdById: spaceId,
      rules: [{ subjectKind: 'role', subjectId: spaceId, level: 'read' }],
    });
    await spacesRepo.update(tx as never, spaceId, { name: 'БЗ 2' });
    await spacesRepo.replaceAccessRules(tx as never, spaceId, 'restricted', 'restricted', [
      { subjectKind: 'user', subjectId: spaceId, level: 'edit' },
    ]);
    expect((await spacesRepo.countPublishedPagesBySpaces([spaceId])).get(spaceId)).toBe(3);
    expect(await spacesRepo.findLinkedSpaces(projectId)).toHaveLength(1);
    await spacesRepo.upsertProjectLink(tx as never, projectId, spaceId, spaceId);
    expect(await spacesRepo.deleteProjectLink(tx as never, projectId, spaceId)).toBe(1);

    const pagesRepo = new KbPagesRepository(tx as never);
    await pagesRepo.lockSpaceTree(tx as never, spaceId);
    expect((await pagesRepo.lockPage(tx as never, pageId))?.version).toBe(1);
    await pagesRepo.findById(pageId);
    await pagesRepo.listTree(spaceId, false);
    await pagesRepo.countInSpace(spaceId);
    await pagesRepo.countChildren(pageId, tx as never);
    expect(await pagesRepo.listSiblingIds(tx as never, spaceId, null)).toEqual([pageId]);
    await pagesRepo.rewriteSortOrder(tx as never, [pageId]);
    await pagesRepo.subtreeWithDepth(tx as never, pageId);
    await pagesRepo.ancestorChain(pageId);
    await pagesRepo.createWithRevision(tx as never, {
      spaceId,
      parentId: null,
      kind: 'page',
      title: 'Т',
      contentMarkdown: '',
      contentSha: '0'.repeat(64),
      status: 'published',
      sortOrder: 0,
      isPinned: false,
      curatorId: null,
      authorId: spaceId,
      publishedAt: new Date(),
    });
    await pagesRepo.updateWithOptionalRevision(
      tx as never,
      pageId,
      { title: 'Т2', updatedById: spaceId },
      {
        version: 2,
        title: 'Т2',
        contentMarkdown: '',
        status: 'published',
        changeNote: null,
        authorId: spaceId,
      },
    );
    await pagesRepo.archiveMany(tx as never, [pageId], spaceId);
    await pagesRepo.deleteById(tx as never, pageId);
    await pagesRepo.listRevisions(pageId);
    await pagesRepo.findRevision(pageId, 1);
    await pagesRepo.countPageFiles(pageId);
    await pagesRepo.attachFile(tx as never, pageId, fileId, spaceId);
    await pagesRepo.detachFile(tx as never, pageId, fileId);
    expect(await pagesRepo.countFileBindings(tx as never, fileId)).toBe(1);
    expect(await pagesRepo.listPageFileIds(tx as never, pageId)).toEqual([fileId]);
    expect((await pagesRepo.findBoundFileIds(tx as never, [fileId])).has(fileId)).toBe(true);
    expect((await pagesRepo.findBoundFileIds(tx as never, [])).size).toBe(0);
    await pagesRepo.searchInSpace(spaceId, '100%_тест', false, spaceId, 10);
    const searchSql = tx.$queryRaw.mock.calls.at(-1)?.[0] as { strings?: string[] } | undefined;
    expect((searchSql?.strings ?? []).join('')).toContain("ESCAPE '\\'");

    const accessRepo = new KbAccessRepository(tx as never);
    await accessRepo.findSpaceForAccess(spaceId);
    await accessRepo.findActiveSpacesForAccess();
    await accessRepo.findSpaceMetaByIds([spaceId]);
    expect(await accessRepo.findPageBindingsByFileId(fileId)).toHaveLength(1);
    tx.$queryRaw.mockResolvedValueOnce([
      { originId: pageId, id: spaceId, status: 'published', authorId: spaceId },
    ]);
    expect((await accessRepo.findPageAncestorsByIds([pageId])).get(pageId)).toHaveLength(1);
    expect((await accessRepo.findPageAncestorsByIds([])).size).toBe(0);
  });
});
