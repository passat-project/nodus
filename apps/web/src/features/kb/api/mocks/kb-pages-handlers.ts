import { http, HttpResponse } from 'msw';
import {
  createKbPageSchema,
  ErrorCode,
  extractPlainTextFromMarkdown,
  KB_FILE_TOKEN_PREFIX,
  KB_LIMITS,
  moveKbPageSchema,
  updateKbPageSchema,
} from '@nodus/contracts';

import {
  getMockKbStore,
  mockKbUserRef,
  toMockPageDetail,
  toMockTreeItem,
} from '../../../../shared/mocks/data/kb.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { isMockKbDescendant, kbMockError, resolveMockKbAccess } from './kb-mock-helpers.js';

/**
 * MSW-хендлеры дерева, страниц, истории версий и файлов модуля «База знаний» (#1208).
 * Воспроизводят серверные инварианты: 409 цикл/конфликт версий, 422 черновик папки, лимит файла.
 */
export const kbPagesHandlers = [
  http.get('/api/v1/kb/spaces/:spaceId/tree', ({ params, request }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const includeArchived = new URL(request.url).searchParams.get('includeArchived') === 'true';
    const items = getMockKbStore()
      .pages.filter((p) => p.spaceId === space.id && (includeArchived || p.status !== 'archived'))
      .map(toMockTreeItem);
    return HttpResponse.json({ spaceId: space.id, items });
  }),

  http.get('/api/v1/kb/spaces/:spaceId/search', ({ params, request }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLowerCase();
    const items = getMockKbStore()
      .pages.filter(
        (p) =>
          p.spaceId === space.id &&
          p.kind === 'page' &&
          p.status !== 'archived' &&
          (p.title.toLowerCase().includes(q) || p.contentMarkdown.toLowerCase().includes(q)),
      )
      .map((p) => ({
        id: p.id,
        title: p.title,
        status: p.status,
        pathLabel: '',
        snippet: extractPlainTextFromMarkdown(p.contentMarkdown).slice(0, 140),
        updatedAt: p.updatedAt,
      }));
    return HttpResponse.json({ items });
  }),

  http.post('/api/v1/kb/spaces/:spaceId/pages', async ({ params, request }) => {
    const actor = getMockActor();
    const store = getMockKbStore();
    const space = store.spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const access = resolveMockKbAccess(space);
    if (access.readOnlyReason === 'space_archived') {
      return kbMockError(409, ErrorCode.KB_SPACE_ARCHIVED, 'Archived');
    }
    if (access.readOnlyReason === 'project_archived') {
      return kbMockError(409, ErrorCode.KB_SPACE_READ_ONLY, 'Read-only');
    }
    const raw = (await request.json()) as Record<string, unknown>;
    if (raw.kind === 'folder' && raw.status === 'draft') {
      return kbMockError(422, ErrorCode.KB_FOLDER_STATUS_INVALID, 'Folder cannot be draft');
    }
    const parsed = createKbPageSchema.safeParse(raw);
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    const data = parsed.data;
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const siblings = store.pages.filter(
      (p) => p.spaceId === space.id && p.parentId === (data.parentId ?? null),
    );
    const status = data.kind === 'folder' ? 'published' : (data.status ?? 'published');
    const page = {
      id,
      spaceId: space.id,
      parentId: data.parentId ?? null,
      kind: data.kind,
      title: data.title,
      contentMarkdown: data.kind === 'folder' ? '' : data.contentMarkdown,
      status,
      sortOrder: siblings.length,
      isPinned: data.isPinned,
      curatorId: data.curatorId ?? null,
      version: 1,
      authorId: actor.id,
      updatedById: actor.id,
      publishedAt: status === 'published' ? now : null,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      attachments: [],
      revisions: [
        {
          id: crypto.randomUUID(),
          pageId: id,
          version: 1,
          title: data.title,
          contentMarkdown: data.kind === 'folder' ? '' : data.contentMarkdown,
          status,
          changeNote: null,
          author: mockKbUserRef(actor.id),
          createdAt: now,
        },
      ],
    };
    store.pages.push(page);
    return HttpResponse.json(toMockPageDetail(page, space, access), { status: 201 });
  }),

  http.get('/api/v1/kb/pages/:pageId', ({ params }) => {
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    const space = page ? store.spaces.find((s) => s.id === page.spaceId) : null;
    if (!page || !space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    return HttpResponse.json(toMockPageDetail(page, space, resolveMockKbAccess(space)));
  }),

  http.patch('/api/v1/kb/pages/:pageId', async ({ params, request }) => {
    const actor = getMockActor();
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    const space = page ? store.spaces.find((s) => s.id === page.spaceId) : null;
    if (!page || !space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    const parsed = updateKbPageSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    const data = parsed.data;
    if (page.kind === 'folder' && data.status === 'draft') {
      return kbMockError(422, ErrorCode.KB_FOLDER_STATUS_INVALID, 'Folder cannot be draft');
    }
    if (data.expectedVersion !== undefined && data.expectedVersion !== page.version) {
      return kbMockError(409, ErrorCode.KB_VERSION_CONFLICT, 'Page version conflict', {
        currentVersion: page.version,
        updatedBy: mockKbUserRef(page.updatedById)?.displayName ?? null,
        updatedAt: page.updatedAt,
      });
    }
    const contentChanged =
      (data.title !== undefined && data.title !== page.title) ||
      (data.contentMarkdown !== undefined && data.contentMarkdown !== page.contentMarkdown);
    const publishedJustNow = page.status !== 'published' && data.status === 'published';
    const now = new Date().toISOString();
    if (data.title !== undefined) page.title = data.title;
    if (data.contentMarkdown !== undefined) {
      page.contentMarkdown = data.contentMarkdown;
    }
    if (data.status !== undefined) page.status = data.status;
    if (data.isPinned !== undefined) page.isPinned = data.isPinned;
    if (data.curatorId !== undefined) page.curatorId = data.curatorId;
    page.updatedById = actor.id;
    page.updatedAt = now;
    if (contentChanged || publishedJustNow) {
      page.version += 1;
      page.revisions.unshift({
        id: crypto.randomUUID(),
        pageId: page.id,
        version: page.version,
        title: page.title,
        contentMarkdown: page.contentMarkdown,
        status: page.status,
        changeNote: data.changeNote ?? null,
        author: mockKbUserRef(actor.id),
        createdAt: now,
      });
    }
    return HttpResponse.json(toMockPageDetail(page, space, resolveMockKbAccess(space)));
  }),

  http.post('/api/v1/kb/pages/:pageId/move', async ({ params, request }) => {
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    if (!page) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    const parsed = moveKbPageSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    const { parentId, position } = parsed.data;
    if (parentId === page.id || (parentId && isMockKbDescendant(page.id, parentId))) {
      return kbMockError(409, ErrorCode.KB_PAGE_CYCLE, 'Cannot move node into its descendant');
    }
    page.parentId = parentId;
    const siblings = store.pages
      .filter((p) => p.spaceId === page.spaceId && p.parentId === parentId && p.id !== page.id)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    siblings.splice(Math.max(0, Math.min(position, siblings.length)), 0, page);
    siblings.forEach((item, idx) => {
      item.sortOrder = idx;
    });
    const items = store.pages
      .filter((p) => p.spaceId === page.spaceId && p.status !== 'archived')
      .map(toMockTreeItem);
    return HttpResponse.json({ spaceId: page.spaceId, items });
  }),

  http.post('/api/v1/kb/pages/:pageId/archive', ({ params }) => {
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    const space = page ? store.spaces.find((s) => s.id === page.spaceId) : null;
    if (!page || !space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    page.status = 'archived';
    page.archivedAt = new Date().toISOString();
    return HttpResponse.json(toMockPageDetail(page, space, resolveMockKbAccess(space)));
  }),

  http.post('/api/v1/kb/pages/:pageId/restore', ({ params }) => {
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    const space = page ? store.spaces.find((s) => s.id === page.spaceId) : null;
    if (!page || !space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    page.status = 'published';
    page.archivedAt = null;
    return HttpResponse.json(toMockPageDetail(page, space, resolveMockKbAccess(space)));
  }),

  http.delete('/api/v1/kb/pages/:pageId', ({ params }) => {
    const store = getMockKbStore();
    const idx = store.pages.findIndex((p) => p.id === params.pageId);
    if (idx < 0) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    if (store.pages.some((p) => p.parentId === params.pageId)) {
      return kbMockError(409, ErrorCode.KB_PAGE_NOT_EMPTY, 'Cannot delete node with children');
    }
    store.pages.splice(idx, 1);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get('/api/v1/kb/pages/:pageId/revisions', ({ params }) => {
    const page = getMockKbStore().pages.find((p) => p.id === params.pageId);
    if (!page) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    return HttpResponse.json({
      items: page.revisions.map((r) => ({
        id: r.id,
        pageId: r.pageId,
        version: r.version,
        title: r.title,
        status: r.status,
        changeNote: r.changeNote,
        author: r.author,
        createdAt: r.createdAt,
      })),
    });
  }),

  http.get('/api/v1/kb/pages/:pageId/revisions/:version', ({ params }) => {
    const page = getMockKbStore().pages.find((p) => p.id === params.pageId);
    const rev = page?.revisions.find((r) => r.version === Number(params.version));
    if (!rev) return kbMockError(404, ErrorCode.NOT_FOUND, 'Revision not found');
    return HttpResponse.json(rev);
  }),

  http.post('/api/v1/kb/pages/:pageId/revisions/:version/restore', ({ params }) => {
    const actor = getMockActor();
    const store = getMockKbStore();
    const page = store.pages.find((p) => p.id === params.pageId);
    const space = page ? store.spaces.find((s) => s.id === page.spaceId) : null;
    const rev = page?.revisions.find((r) => r.version === Number(params.version));
    if (!page || !space || !rev) return kbMockError(404, ErrorCode.NOT_FOUND, 'Revision not found');
    page.version += 1;
    page.title = rev.title;
    page.contentMarkdown = rev.contentMarkdown;
    page.updatedAt = new Date().toISOString();
    page.revisions.unshift({
      id: crypto.randomUUID(),
      pageId: page.id,
      version: page.version,
      title: page.title,
      contentMarkdown: page.contentMarkdown,
      status: page.status,
      changeNote: `Восстановлено из версии v${rev.version}`,
      author: mockKbUserRef(actor.id),
      createdAt: page.updatedAt,
    });
    return HttpResponse.json(toMockPageDetail(page, space, resolveMockKbAccess(space)));
  }),

  http.post('/api/v1/kb/pages/:pageId/files', async ({ params, request }) => {
    const page = getMockKbStore().pages.find((p) => p.id === params.pageId);
    if (!page) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    const form = await request.formData();
    const size = Number(form.get('size') ?? 0);
    if (size > KB_LIMITS.fileMaxBytes) {
      return kbMockError(413, ErrorCode.KB_FILE_TOO_LARGE, 'Too large');
    }
    const file = form.get('file');
    const name = file instanceof File ? file.name : 'file.bin';
    const mime =
      file instanceof File ? file.type || 'application/octet-stream' : 'application/octet-stream';
    const fileId = crypto.randomUUID();
    const attachment = {
      fileId,
      token: `${KB_FILE_TOKEN_PREFIX}${fileId}`,
      name,
      mime,
      size: file instanceof File ? file.size : size,
      url: file instanceof File ? URL.createObjectURL(file) : `/api/v1/files/${fileId}/content`,
      createdAt: new Date().toISOString(),
    };
    page.attachments.push(attachment);
    return HttpResponse.json(attachment, { status: 201 });
  }),

  http.delete('/api/v1/kb/pages/:pageId/files/:fileId', ({ params }) => {
    const page = getMockKbStore().pages.find((p) => p.id === params.pageId);
    if (!page) return kbMockError(404, ErrorCode.NOT_FOUND, 'Page not found');
    page.attachments = page.attachments.filter((a) => a.fileId !== params.fileId);
    return new HttpResponse(null, { status: 204 });
  }),
];
