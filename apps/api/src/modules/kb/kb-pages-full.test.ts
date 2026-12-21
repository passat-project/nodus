import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, KB_EVENTS, KB_LIMITS } from '@nodus/contracts';

import { buildKbPageUpdatePlan } from './kb-page-update.helper.js';
import { KbPagesMapper } from './kb-pages.mapper.js';
import { KbPagesTreeService } from './kb-pages-tree.service.js';
import { KbPagesService } from './kb-pages.service.js';

/**
 * Расширенные юнит-тесты жизненного цикла страниц, утилит, маппера и расчёта прав БЗ (#1208).
 */
describe('KbPagesService, KbPagesTreeService, KbPagesMapper и утилиты БЗ', () => {
  const actor = { id: '00000000-0000-4000-8000-000000000010', permissions: [] };
  const spaceId = '00000000-0000-4000-8000-00000000b001';
  const folderId = '00000000-0000-4000-8000-00000000b101';
  const pageId = '00000000-0000-4000-8000-00000000b102';
  const fileId = '00000000-0000-4000-8000-00000000f001';
  const now = new Date('2026-12-01T12:00:00.000Z');
  const writable = { canRead: true, canEdit: true, canManage: false, readOnlyReason: null };

  const makePageRow = (overrides: Record<string, unknown> = {}) => ({
    id: pageId,
    spaceId,
    parentId: folderId,
    kind: 'page',
    title: 'Статья v1',
    contentMarkdown: '## Введение\n\nРабочий текст статьи про портал.',
    contentSha: 'a'.repeat(64),
    status: 'published',
    sortOrder: 0,
    isPinned: false,
    curatorId: actor.id,
    version: 1,
    authorId: actor.id,
    updatedById: actor.id,
    publishedAt: now,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    space: { id: spaceId, kind: 'corporate', name: 'Руководство', projectId: null },
    files: [{ fileId, createdAt: now }],
    ...overrides,
  });

  function buildFixture(repoOverrides: Record<string, unknown> = {}) {
    const row = makePageRow();
    const treeRows = [
      {
        id: folderId,
        spaceId,
        parentId: null,
        kind: 'folder',
        title: 'Раздел',
        status: 'published',
        sortOrder: 0,
        isPinned: false,
        curatorId: null,
        authorId: actor.id,
        version: 1,
        updatedAt: now,
      },
      {
        id: pageId,
        spaceId,
        parentId: folderId,
        kind: 'page',
        title: 'Статья v1',
        status: 'published',
        sortOrder: 0,
        isPinned: true,
        curatorId: null,
        authorId: actor.id,
        version: 1,
        updatedAt: now,
      },
    ];
    const revRow = {
      id: 'rev-1',
      pageId,
      version: 1,
      title: 'Статья v1',
      contentMarkdown: 'Текст v1',
      status: 'published',
      changeNote: null,
      authorId: actor.id,
      createdAt: now,
    };

    const repo = {
      lockSpaceTree: vi.fn().mockResolvedValue(undefined),
      lockPage: vi
        .fn()
        .mockResolvedValue({ id: pageId, version: 1, updatedById: actor.id, updatedAt: now }),
      findById: vi.fn().mockResolvedValue(row),
      listTree: vi.fn().mockResolvedValue(treeRows),
      countInSpace: vi.fn().mockResolvedValue(2),
      countChildren: vi.fn().mockResolvedValue(0),
      subtreeWithDepth: vi
        .fn()
        .mockResolvedValue([{ id: pageId, depthOffset: 0, status: 'published' }]),
      ancestorChain: vi.fn().mockImplementation(async (id: string) =>
        id === folderId
          ? [
              {
                id: folderId,
                parentId: null,
                kind: 'folder',
                title: 'Раздел',
                status: 'published',
                authorId: actor.id,
              },
            ]
          : [
              {
                id: pageId,
                parentId: folderId,
                kind: 'page',
                title: 'Статья v1',
                status: 'published',
                authorId: actor.id,
              },
              {
                id: folderId,
                parentId: null,
                kind: 'folder',
                title: 'Раздел',
                status: 'published',
                authorId: actor.id,
              },
            ],
      ),
      listSiblingIds: vi.fn().mockResolvedValue([pageId]),
      rewriteSortOrder: vi.fn().mockResolvedValue(undefined),
      createWithRevision: vi.fn().mockResolvedValue(row),
      updateWithOptionalRevision: vi
        .fn()
        .mockResolvedValue(makePageRow({ version: 2, title: 'Статья v2' })),
      archiveMany: vi.fn().mockResolvedValue(undefined),
      listPageFileIds: vi.fn().mockResolvedValue([fileId]),
      findBoundFileIds: vi.fn().mockResolvedValue(new Set()),
      deleteById: vi.fn().mockResolvedValue(undefined),
      listRevisions: vi.fn().mockResolvedValue([revRow]),
      findRevision: vi.fn().mockResolvedValue(revRow),
      searchInSpace: vi.fn().mockResolvedValue([
        {
          id: pageId,
          title: 'Статья v1',
          contentMarkdown: '## Глава\nТекст поиска портал Nodus',
          status: 'published',
          updatedAt: now,
        },
      ]),
      ...repoOverrides,
    };
    const accessRepo = { findSpaceForAccess: vi.fn().mockResolvedValue(row.space) };
    const access = {
      resolveSpaceAccess: vi.fn().mockResolvedValue(writable),
      assertSpaceReadable: vi.fn(),
      assertSpaceWritable: vi.fn(),
      canReadPage: vi.fn().mockReturnValue(true),
    };
    const users = {
      findRefs: vi
        .fn()
        .mockResolvedValue([{ id: actor.id, displayName: 'Иванов И.', avatarUrl: null }]),
    };
    const fileObjects = {
      refs: vi
        .fn()
        .mockResolvedValue([{ id: fileId, name: 'schema.png', mime: 'image/png', size: 2048 }]),
    };
    const signedUrls = {
      fileContentUrl: vi.fn((id: string) => `/api/v1/files/${id}/content?sig=ok`),
    };
    const mapper = new KbPagesMapper(users as never, fileObjects as never, signedUrls as never);
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const storage = { remove: vi.fn().mockResolvedValue(undefined) };

    const pages = new KbPagesService(
      repo as never,
      accessRepo as never,
      access as never,
      mapper,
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
      mapper,
      txRunner as never,
      eventBus as never,
    );
    return { repo, access, mapper, eventBus, pages, tree };
  }

  it('buildKbPageUpdatePlan поднимает версию только при смене заголовка/текста и фиксирует публикацию', () => {
    const draft = makePageRow({ status: 'draft' });
    const plan = buildKbPageUpdatePlan(
      draft as never,
      1,
      { title: 'Новый', status: 'published', changeNote: 'Готово' },
      actor.id,
    );
    expect(plan.contentChanged).toBe(true);
    expect(plan.publishedJustNow).toBe(true);
    expect(plan.revision?.version).toBe(2);

    const pinOnly = buildKbPageUpdatePlan(makePageRow() as never, 2, { isPinned: true }, actor.id);
    expect(pinOnly.contentChanged).toBe(false);
    expect(pinOnly.revision).toBeUndefined();

    // Публикация черновика без правки текста всё равно пишет опубликованный снимок ревизии.
    const publishOnly = buildKbPageUpdatePlan(draft as never, 1, { status: 'published' }, actor.id);
    expect(publishOnly.publishedJustNow).toBe(true);
    expect(publishOnly.revision).toMatchObject({ version: 2, status: 'published' });
  });

  it('getTree, getPage, createPage, updatePage, archivePage, restorePage, deletePage и searchInSpace', async () => {
    const { pages, tree: treeService, repo, eventBus } = buildFixture();

    const tree = await pages.getTree(actor, spaceId, false);
    expect(tree.items).toHaveLength(2);

    const detail = await pages.getPage(actor, pageId);
    expect(detail.breadcrumbs).toEqual([{ id: folderId, kind: 'folder', title: 'Раздел' }]);
    expect(detail.attachments[0]?.url).toContain('/api/v1/files/');

    await pages.createPage(actor, spaceId, {
      kind: 'page',
      parentId: folderId,
      title: 'Новая',
      contentMarkdown: 'Текст',
      status: 'published',
      isPinned: false,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_CREATED,
      expect.anything(),
      expect.anything(),
    );

    repo.countInSpace.mockResolvedValueOnce(KB_LIMITS.spaceMaxPages);
    await expect(
      pages.createPage(actor, spaceId, {
        kind: 'page',
        title: 'Лимит',
        contentMarkdown: '',
        isPinned: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_SPACE_LIMIT });

    await pages.updatePage(actor, pageId, {
      title: 'Статья v2',
      contentMarkdown: 'Текст v2',
      expectedVersion: 1,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_UPDATED,
      expect.anything(),
      expect.anything(),
    );

    await pages.archivePage(actor, pageId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_ARCHIVED,
      expect.anything(),
      expect.anything(),
    );

    repo.findById.mockResolvedValueOnce(makePageRow({ status: 'archived', parentId: folderId }));
    repo.findById.mockResolvedValueOnce(makePageRow({ status: 'archived', parentId: folderId }));
    repo.findById.mockResolvedValueOnce(makePageRow({ id: folderId, status: 'archived' }));
    await pages.restorePage(actor, pageId);
    expect(repo.updateWithOptionalRevision).toHaveBeenLastCalledWith(
      expect.anything(),
      pageId,
      expect.objectContaining({ parentId: null, status: 'published' }),
    );

    repo.findById.mockResolvedValueOnce(makePageRow({ status: 'draft' }));
    repo.findById.mockResolvedValueOnce(makePageRow({ status: 'draft' }));
    await pages.deletePage(actor, pageId);
    expect(repo.deleteById).toHaveBeenCalledWith(expect.anything(), pageId);

    const found = await treeService.searchInSpace(actor, spaceId, { q: 'портал', limit: 10 });
    expect(found.items[0]?.pathLabel).toBe('Раздел');
  });

  it('KbPagesTreeService: movePage (смена родителя и переупорядочивание) и история ревизий', async () => {
    const { tree, repo, eventBus } = buildFixture();

    await tree.movePage(actor, pageId, { parentId: folderId, position: 0 });
    expect(repo.rewriteSortOrder).toHaveBeenCalled();

    await tree.movePage(actor, pageId, { parentId: null, position: 0 });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_MOVED,
      expect.anything(),
      expect.anything(),
    );

    const revs = await tree.listRevisions(actor, pageId);
    expect(revs.items).toHaveLength(1);

    const revDetail = await tree.getRevision(actor, pageId, 1);
    expect(revDetail.contentMarkdown).toBe('Текст v1');

    const restored = await tree.restoreRevision(actor, pageId, 1);
    expect(restored.version).toBe(2);
  });
});
