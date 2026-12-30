import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, KB_EVENTS, Permission } from '@nodus/contracts';

import type { KbSpaceAccessRecord } from './kb-access.repository.js';
import { KbAccessService } from './kb-access.service.js';
import { runWithKbFileTrash } from './kb-file-trash.helper.js';
import { KbFilesService } from './kb-files.service.js';
import { KbPagesTreeService } from './kb-pages-tree.service.js';
import { KbPagesService } from './kb-pages.service.js';
import { KbSpacesService } from './kb-spaces.service.js';

const actor = {
  id: '00000000-0000-4000-8000-000000000010',
  permissions: [Permission.KB_MANAGE_ALL],
};
const spaceId = '00000000-0000-4000-8000-00000000b001';
const pageId = '00000000-0000-4000-8000-00000000b101';
const childId = '00000000-0000-4000-8000-00000000b102';
const fileId = '00000000-0000-4000-8000-00000000f101';

/** Фабрика записи базы знаний для тестов закалки PR 4C. */
function makeSpace(patch: Partial<KbSpaceAccessRecord> = {}): KbSpaceAccessRecord {
  return {
    id: spaceId,
    kind: 'corporate',
    projectId: null,
    name: 'База',
    readMode: 'all',
    editMode: 'restricted',
    projectEditMode: 'participants',
    curatorId: actor.id,
    isSystem: false,
    createdById: actor.id,
    archivedAt: null,
    accessRules: [],
    ...patch,
  };
}

/** Фабрика записи страницы для тестов закалки PR 4C. */
function makePage(patch: Record<string, unknown> = {}) {
  const now = new Date('2026-12-01T10:00:00.000Z');
  return {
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
    version: 2,
    authorId: actor.id,
    updatedById: actor.id,
    publishedAt: now,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    space: makeSpace(),
    files: [],
    ...patch,
  };
}

describe('PR 4C закалка KB: W11-10 и W11-12 (#1709)', () => {
  it('W11-10: evaluateCorporateSpace не даёт правку постороннему при readMode=restricted и editMode=all', async () => {
    const access = new KbAccessService(
      {} as never,
      { effectiveRoleIds: vi.fn().mockResolvedValue([]) } as never,
      { departmentAncestorIds: vi.fn().mockResolvedValue([]) } as never,
      {
        viewScopeFor: vi.fn(),
        freshViewScopeFor: vi.fn(),
        knowledgeStates: vi.fn(),
        rolesIn: vi.fn(),
      } as never,
    );
    const outsider = { id: '00000000-0000-4000-8000-000000000099', permissions: [] };
    const result = await access.resolveSpaceAccess(
      makeSpace({ readMode: 'restricted', editMode: 'all', curatorId: actor.id }),
      outsider,
    );
    expect(result.canRead).toBe(false);
    expect(result.canEdit).toBe(false);
  });

  it('W11-10: KbSpacesService.createSpace и replaceAccess отвергают restricted + all', async () => {
    const existing = {
      ...makeSpace(),
      slug: 's',
      description: '',
      icon: 'book-open',
      tone: 1,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const service = new KbSpacesService(
      { findById: vi.fn().mockResolvedValue(existing) } as never,
      {
        resolveSpaceAccess: vi.fn().mockResolvedValue({
          canRead: true,
          canEdit: true,
          canManage: true,
          readOnlyReason: null,
        }),
        assertSpaceManageable: vi.fn(),
      } as never,
      {} as never,
      { run: vi.fn() } as never,
      { emit: vi.fn() } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.createSpace(actor, {
        kind: 'corporate',
        name: 'Секрет',
        description: '',
        icon: 'book-open',
        tone: 1,
        readMode: 'restricted',
        editMode: 'all',
        projectEditMode: 'participants',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    await expect(
      service.replaceAccess(actor, spaceId, {
        readMode: 'restricted',
        editMode: 'all',
        rules: [],
      }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('W11-12: restorePage отвергает draft (409), а deletePage под локом перепроверяет status=published', async () => {
    const repo = {
      findById: vi.fn(),
      lockSpaceTree: vi.fn().mockResolvedValue(undefined),
      lockPage: vi.fn().mockResolvedValue({
        id: pageId,
        status: 'published',
        version: 2,
        updatedById: actor.id,
        updatedAt: new Date('2026-12-01T10:00:00.000Z'),
      }),
      listExclusivePageFileIds: vi.fn().mockResolvedValue([]),
      countChildren: vi.fn().mockResolvedValue(0),
      listPageFileIds: vi.fn().mockResolvedValue([]),
      deleteById: vi.fn(),
      findBoundFileIds: vi.fn().mockResolvedValue(new Set()),
    };
    const access = {
      resolveSpaceAccess: vi
        .fn()
        .mockResolvedValue({ canRead: true, canEdit: true, canManage: true, readOnlyReason: null }),
      assertSpaceWritable: vi.fn(),
    };
    const pages = new KbPagesService(
      repo as never,
      {} as never,
      access as never,
      {} as never,
      { run: vi.fn(async (fn) => fn({})) } as never,
      { emit: vi.fn() } as never,
      {} as never,
      { remove: vi.fn() } as never,
    );

    repo.findById.mockResolvedValueOnce(makePage({ status: 'draft' }));
    await expect(pages.restorePage(actor, pageId)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });

    // Гонка: до транзакции страница была draft, а под lockSpaceTree уже стала published.
    repo.findById
      .mockResolvedValueOnce(makePage({ status: 'draft' }))
      .mockResolvedValueOnce(makePage({ status: 'published' }));
    await expect(pages.deletePage(actor, pageId)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });
    expect(repo.deleteById).not.toHaveBeenCalled();
  });

  it('W11-12: restoreRevision проверяет expectedVersion (409) и при смене title эмитит subtree', async () => {
    const repo = {
      findRevision: vi.fn().mockResolvedValue({
        version: 1,
        title: 'Старый заголовок',
        contentMarkdown: 'Старый текст',
      }),
      lockSpaceTree: vi.fn().mockResolvedValue(undefined),
      lockPage: vi.fn().mockResolvedValue({
        id: pageId,
        status: 'published',
        version: 3,
        updatedById: actor.id,
        updatedAt: new Date('2026-12-01T12:00:00.000Z'),
      }),
      findById: vi.fn().mockResolvedValue(makePage({ title: 'Новый заголовок', version: 3 })),
      updateWithOptionalRevision: vi
        .fn()
        .mockResolvedValue(makePage({ title: 'Старый заголовок', version: 4 })),
      subtreeWithDepth: vi.fn().mockResolvedValue([
        { id: pageId, depthOffset: 0, status: 'published' },
        { id: childId, depthOffset: 1, status: 'published' },
      ]),
    };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const tree = new KbPagesTreeService(
      repo as never,
      {} as never,
      {
        loadWritablePage: vi.fn().mockResolvedValue({
          existing: makePage({ title: 'Новый заголовок', version: 3 }),
          spaceAccess: { canRead: true, canEdit: true, canManage: true, readOnlyReason: null },
        }),
        loadBreadcrumbs: vi.fn().mockResolvedValue([]),
      } as never,
      {} as never,
      { toPageDetail: vi.fn().mockImplementation((row) => row) } as never,
      { run: vi.fn(async (fn) => fn({})) } as never,
      eventBus as never,
      { findRefs: vi.fn().mockResolvedValue([{ id: actor.id, displayName: 'Редактор' }]) } as never,
    );

    await expect(tree.restoreRevision(actor, pageId, 1, 2)).rejects.toMatchObject({
      code: ErrorCode.KB_VERSION_CONFLICT,
    });

    await tree.restoreRevision(actor, pageId, 1, 3);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.PAGE_UPDATED,
      expect.objectContaining({ affectedPageIds: [pageId, childId], affectsSubtree: true }),
      expect.anything(),
    );
  });

  it('W11-12: deleteFile запрещает архивную статью (409), а runWithKbFileTrash откатывает trash при разделяемом файле', async () => {
    const repo = {
      findById: vi.fn().mockResolvedValue(makePage({ status: 'archived' })),
      ancestorChain: vi.fn().mockResolvedValue([]),
    };
    const files = new KbFilesService(
      repo as never,
      {
        resolveSpaceAccess: vi.fn().mockResolvedValue({
          canRead: true,
          canEdit: true,
          canManage: true,
          readOnlyReason: null,
        }),
        assertSpaceWritable: vi.fn(),
      } as never,
      { run: vi.fn() } as never,
      { fileContentUrl: vi.fn() } as never,
      { remove: vi.fn(), trash: vi.fn() } as never,
    );
    await expect(files.deleteFile(actor, pageId, fileId)).rejects.toMatchObject({
      code: ErrorCode.CONFLICT,
    });

    // Если файл привязан ещё к другой странице (`orphanedFileIds = []`), `beforeMutate` возвращает `[]`,
    // и транзакция `storage.trash` коммитит доменную отвязку без `UPDATE file_objects` и без потери row lock.
    const txRunner = { run: vi.fn(async (fn) => fn({ plainTx: true })) };
    let trashedIds: string[] = [];
    const storage = {
      remove: vi.fn(),
      trash: vi.fn(async (ids, opts) => {
        const selected = await opts.beforeMutate({ trashTx: true }, ids);
        const resolved: string[] = Array.isArray(selected) ? selected : ids;
        trashedIds = resolved;
        return { affectedCount: resolved.length, freedBytes: 0, affectedIds: resolved };
      }),
    };
    const mutate = vi.fn().mockResolvedValue({ result: 'ok', orphanedFileIds: [] });

    const outcome = await runWithKbFileTrash(
      { txRunner: txRunner as never, storage: storage as never },
      { candidateFileIds: [fileId], actorId: actor.id, mutate },
    );
    expect(outcome).toBe('ok');
    expect(trashedIds).toEqual([]);
    expect(txRunner.run).not.toHaveBeenCalled();
  });
});
