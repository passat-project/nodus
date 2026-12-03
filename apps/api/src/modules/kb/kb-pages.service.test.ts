import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, KB_LIMITS } from '@nodus/contracts';

import { KbPagesTreeService } from './kb-pages-tree.service.js';
import { KbPagesService } from './kb-pages.service.js';

/**
 * Юнит-тесты бизнес-инвариантов дерева и правок `KbPagesService` / `KbPagesTreeService` (#1208):
 * конфликт версий (409), запрет черновика для папки (422), цикл переноса (409),
 * потолок глубины > 12 (409) и удаление непустого узла (409).
 */
describe('KbPagesService и KbPagesTreeService', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000010', permissions: [] };
  const spaceId = '00000000-0000-4000-8000-000000000100';
  const pageId = '00000000-0000-4000-8000-000000000201';
  const childId = '00000000-0000-4000-8000-000000000202';
  const writable = { canRead: true, canEdit: true, canManage: false, readOnlyReason: null };

  function makeServices(repoOverrides: Record<string, unknown> = {}) {
    const basePage = {
      id: pageId,
      spaceId,
      parentId: null,
      kind: 'page',
      title: 'Статья',
      contentMarkdown: 'Текст',
      contentSha: 'a'.repeat(64),
      status: 'published',
      sortOrder: 0,
      isPinned: false,
      curatorId: null,
      version: 3,
      authorId: actor.id,
      updatedById: actor.id,
      publishedAt: new Date(),
      archivedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      space: { id: spaceId, kind: 'corporate', name: 'БЗ', projectId: null },
      files: [],
    };
    const repo = {
      lockSpaceTree: vi.fn().mockResolvedValue(undefined),
      lockPage: vi.fn().mockResolvedValue({
        id: pageId,
        version: 3,
        updatedById: actor.id,
        updatedAt: new Date('2026-12-02T12:00:00.000Z'),
      }),
      findById: vi.fn().mockResolvedValue(basePage),
      countInSpace: vi.fn().mockResolvedValue(5),
      countChildren: vi.fn().mockResolvedValue(0),
      subtreeWithDepth: vi
        .fn()
        .mockResolvedValue([{ id: pageId, depthOffset: 0, status: 'published' }]),
      ancestorChain: vi.fn().mockResolvedValue([
        {
          id: pageId,
          parentId: null,
          kind: 'page',
          title: 'Статья',
          status: 'published',
          authorId: actor.id,
        },
      ]),
      listSiblingIds: vi.fn().mockResolvedValue([pageId]),
      rewriteSortOrder: vi.fn().mockResolvedValue(undefined),
      listTree: vi.fn().mockResolvedValue([]),
      listPageFileIds: vi.fn().mockResolvedValue([]),
      findBoundFileIds: vi.fn().mockResolvedValue(new Set()),
      deleteById: vi.fn().mockResolvedValue(undefined),
      listRevisions: vi.fn().mockResolvedValue([]),
      findRevision: vi.fn().mockResolvedValue(null),
      searchInSpace: vi.fn().mockResolvedValue([]),
      ...repoOverrides,
    };
    const accessRepo = { findSpaceForAccess: vi.fn().mockResolvedValue(basePage.space) };
    const access = {
      resolveSpaceAccess: vi.fn().mockResolvedValue(writable),
      assertSpaceReadable: vi.fn(),
      assertSpaceWritable: vi.fn(),
      canReadPage: vi.fn().mockReturnValue(true),
    };
    const mapper = {
      toPageDetail: vi.fn((p: unknown) => p),
      toTreeItem: vi.fn((x: unknown) => x),
      toRevisionSummaries: vi.fn(async (rows: unknown[]) => rows),
      toRevisionDetail: vi.fn(async (r: unknown) => r),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const users = {
      findRefs: vi.fn().mockResolvedValue([{ id: actor.id, displayName: 'Иванов И.' }]),
    };
    const storage = { remove: vi.fn().mockResolvedValue(undefined) };

    const pages = new KbPagesService(
      repo as never,
      accessRepo as never,
      access as never,
      mapper as never,
      txRunner as never,
      eventBus as never,
      users as never,
      storage as never,
    );
    const tree = new KbPagesTreeService(
      repo as never,
      accessRepo as never,
      pages,
      access as never,
      mapper as never,
      txRunner as never,
      eventBus as never,
    );
    return { pages, tree, repo, access, storage };
  }

  it('возвращает 409 KB_VERSION_CONFLICT при устаревшем expectedVersion', async () => {
    const { pages } = makeServices();
    await expect(
      pages.updatePage(actor, pageId, { title: 'Новое', expectedVersion: 2 }),
    ).rejects.toMatchObject({
      code: ErrorCode.KB_VERSION_CONFLICT,
      details: expect.objectContaining({ currentVersion: 3 }),
    });
  });

  it('запрещает переводить папку в статус draft (422 KB_FOLDER_STATUS_INVALID)', async () => {
    const { pages } = makeServices({
      findById: vi.fn().mockResolvedValue({
        id: pageId,
        spaceId,
        kind: 'folder',
        status: 'published',
        space: { id: spaceId },
      }),
    });
    await expect(pages.updatePage(actor, pageId, { status: 'draft' })).rejects.toMatchObject({
      code: ErrorCode.KB_FOLDER_STATUS_INVALID,
    });
  });

  it('предотвращает цикл при переносе папки в саму себя или в своего потомка (409 KB_PAGE_CYCLE)', async () => {
    const { tree } = makeServices({
      findById: vi.fn().mockImplementation(async (id: string) => ({
        id,
        spaceId,
        parentId: id === childId ? pageId : null,
        kind: 'folder',
        status: 'published',
        space: { id: spaceId },
      })),
      subtreeWithDepth: vi.fn().mockResolvedValue([
        { id: pageId, depthOffset: 0, status: 'published' },
        { id: childId, depthOffset: 1, status: 'published' },
      ]),
    });

    await expect(
      tree.movePage(actor, pageId, { parentId: pageId, position: 0 }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_PAGE_CYCLE });

    await expect(
      tree.movePage(actor, pageId, { parentId: childId, position: 0 }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_PAGE_CYCLE });
  });

  it('ограничивает глубину дерева потолком KB_LIMITS.treeMaxDepth (409 KB_DEPTH_LIMIT)', async () => {
    const deepParentId = '00000000-0000-4000-8000-000000000299';
    const { tree } = makeServices({
      findById: vi.fn().mockImplementation(async (id: string) => ({
        id,
        spaceId,
        parentId: null,
        kind: 'folder',
        status: 'published',
        space: { id: spaceId },
      })),
      subtreeWithDepth: vi.fn().mockResolvedValue([
        { id: pageId, depthOffset: 0, status: 'published' },
        { id: childId, depthOffset: 1, status: 'published' },
      ]),
      ancestorChain: vi.fn().mockResolvedValue(
        Array.from({ length: KB_LIMITS.treeMaxDepth - 1 }, (_, idx) => ({
          id: `00000000-0000-4000-8000-0000000009${String(idx).padStart(2, '0')}`,
          parentId: null,
          kind: 'folder',
          title: `Уровень ${idx}`,
          status: 'published',
        })),
      ),
    });

    await expect(
      tree.movePage(actor, pageId, { parentId: deepParentId, position: 0 }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_DEPTH_LIMIT });
  });

  it('запрещает удаление непустого архивного узла (409 KB_PAGE_NOT_EMPTY)', async () => {
    const { pages } = makeServices({
      findById: vi.fn().mockResolvedValue({
        id: pageId,
        spaceId,
        kind: 'folder',
        status: 'archived',
        space: { id: spaceId },
      }),
      countChildren: vi.fn().mockResolvedValue(2),
    });

    await expect(pages.deletePage(actor, pageId)).rejects.toMatchObject({
      code: ErrorCode.KB_PAGE_NOT_EMPTY,
    });
  });

  it('deletePage удаляет осиротевшие файлы из FILE_STORAGE и не трогает файлы с другими привязками', async () => {
    const orphanFileId = '00000000-0000-4000-8000-00000000f001';
    const sharedFileId = '00000000-0000-4000-8000-00000000f002';
    const { pages, storage } = makeServices({
      findById: vi.fn().mockResolvedValue({
        id: pageId,
        spaceId,
        kind: 'page',
        status: 'archived',
        space: { id: spaceId },
      }),
      listPageFileIds: vi.fn().mockResolvedValue([orphanFileId, sharedFileId]),
      findBoundFileIds: vi.fn().mockResolvedValue(new Set([sharedFileId])),
    });

    await pages.deletePage(actor, pageId);
    expect(storage.remove).toHaveBeenCalledWith([orphanFileId]);
  });

  it('скрывает чужие черновые ревизии и опубликованную статью под черновым родителем от читателя', async () => {
    const readerAccess = {
      canRead: true,
      canEdit: false,
      canManage: false,
      readOnlyReason: 'no_edit_access' as const,
    };
    const otherAuthor = '00000000-0000-4000-8000-000000000099';
    const draftParentId = '00000000-0000-4000-8000-000000000250';
    const canReadImpl = (row: { status: string; authorId: string }) =>
      row.status === 'published' || row.authorId === actor.id;

    // 1. Читатель получает 404 на опубликованную статью под чужим черновиком.
    const hiddenFixture = makeServices({
      ancestorChain: vi.fn().mockResolvedValue([
        {
          id: pageId,
          parentId: draftParentId,
          kind: 'page',
          title: 'Дочерняя',
          status: 'published',
          authorId: otherAuthor,
        },
        {
          id: draftParentId,
          parentId: null,
          kind: 'page',
          title: 'Скрытый черновик',
          status: 'draft',
          authorId: otherAuthor,
        },
      ]),
    });
    hiddenFixture.access.resolveSpaceAccess.mockResolvedValue(readerAccess);
    hiddenFixture.access.canReadPage.mockImplementation(canReadImpl);
    await expect(hiddenFixture.pages.getPage(actor, pageId)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    // 2. В списке ревизий и getRevision чужие черновые ревизии скрыты от читателя.
    const revFixture = makeServices({
      listRevisions: vi.fn().mockResolvedValue([
        { id: 'r1', version: 1, status: 'draft', authorId: otherAuthor },
        { id: 'r2', version: 2, status: 'published', authorId: otherAuthor },
      ]),
      findRevision: vi.fn().mockResolvedValue({
        id: 'r1',
        version: 1,
        status: 'draft',
        authorId: otherAuthor,
      }),
    });
    revFixture.access.resolveSpaceAccess.mockResolvedValue(readerAccess);
    revFixture.access.canReadPage.mockImplementation(canReadImpl);
    const list = await revFixture.tree.listRevisions(actor, pageId);
    expect(list.items).toHaveLength(1);
    await expect(revFixture.tree.getRevision(actor, pageId, 1)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    // 3. Анти-оракул: write-мутация читателя по скрытому черновику отвечает 404, не 403.
    hiddenFixture.access.assertSpaceWritable.mockImplementation(() => {
      throw new Error('must not leak 403');
    });
    await expect(
      hiddenFixture.pages.updatePage(actor, pageId, { title: 'Попытка' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
