import { http, HttpResponse } from 'msw';
import {
  createKbSpaceSchema,
  ErrorCode,
  linkProjectSpaceSchema,
  slugifyKbText,
  updateKbSpaceAccessSchema,
  updateKbSpaceSchema,
} from '@nodus/contracts';

import { demoProjectRows } from '../../../../shared/mocks/data/projects.js';
import {
  getMockKbStore,
  toMockSpaceDetail,
  toMockSpaceSummary,
  type MockKbSpaceRecord,
} from '../../../../shared/mocks/data/kb.js';
import { getMockActor } from '../../../../shared/mocks/mock-actor.js';
import { kbMockError, resolveMockKbAccess } from './kb-mock-helpers.js';

/**
 * MSW-хендлеры пространств (баз знаний) и связей проектов с корпоративными БЗ (#1208).
 */
export const kbSpacesHandlers = [
  http.get('/api/v1/kb/spaces', ({ request }) => {
    const url = new URL(request.url);
    const kind = url.searchParams.get('kind');
    const includeArchived = url.searchParams.get('includeArchived') === 'true';
    const items = getMockKbStore()
      .spaces.filter((s) => (!kind || s.kind === kind) && (includeArchived || !s.archivedAt))
      .map((s) => ({ s, access: resolveMockKbAccess(s) }))
      .filter(({ access }) => access.canRead)
      .map(({ s, access }) => toMockSpaceSummary(s, access));
    return HttpResponse.json({ items });
  }),

  http.post('/api/v1/kb/spaces', async ({ request }) => {
    const actor = getMockActor();
    const parsed = createKbSpaceSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    const data = parsed.data;
    if (
      data.kind === 'project' &&
      getMockKbStore().spaces.some((s) => s.projectId === data.projectId)
    ) {
      return kbMockError(
        409,
        ErrorCode.KB_PROJECT_SPACE_EXISTS,
        'Project already has a knowledge base',
      );
    }
    const now = new Date().toISOString();
    const project = data.projectId ? demoProjectRows.find((p) => p.id === data.projectId) : null;
    const name = data.name ?? `База знаний: ${project?.name ?? 'Проект'}`;
    const record: MockKbSpaceRecord = {
      id: crypto.randomUUID(),
      kind: data.kind,
      projectId: data.projectId ?? null,
      name,
      slug: `${slugifyKbText(name)}-${Date.now().toString(36)}`,
      description: data.description,
      icon: data.icon,
      tone: data.tone,
      readMode: data.kind === 'project' ? 'all' : data.readMode,
      editMode: data.kind === 'project' ? 'restricted' : data.editMode,
      projectEditMode: data.projectEditMode,
      curatorId: data.curatorId ?? actor.id,
      createdById: actor.id,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
      accessRules: (data.accessRules ?? []).map((r) => ({
        id: crypto.randomUUID(),
        ...r,
        subjectLabel: r.subjectId,
      })),
    };
    getMockKbStore().spaces.push(record);
    return HttpResponse.json(toMockSpaceDetail(record, resolveMockKbAccess(record)), {
      status: 201,
    });
  }),

  http.get('/api/v1/kb/spaces/:spaceId', ({ params }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const access = resolveMockKbAccess(space);
    if (!access.canRead) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    return HttpResponse.json(toMockSpaceDetail(space, access));
  }),

  http.patch('/api/v1/kb/spaces/:spaceId', async ({ params, request }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const access = resolveMockKbAccess(space);
    if (!access.canManage) return kbMockError(403, ErrorCode.FORBIDDEN, 'No manage access');
    const parsed = updateKbSpaceSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    Object.assign(space, parsed.data, { updatedAt: new Date().toISOString() });
    return HttpResponse.json(toMockSpaceDetail(space, resolveMockKbAccess(space)));
  }),

  http.put('/api/v1/kb/spaces/:spaceId/access', async ({ params, request }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    const access = resolveMockKbAccess(space);
    if (!access.canManage) return kbMockError(403, ErrorCode.FORBIDDEN, 'No manage access');
    const parsed = updateKbSpaceAccessSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    space.readMode = parsed.data.readMode;
    space.editMode = parsed.data.editMode;
    space.accessRules = parsed.data.rules.map((r) => ({
      id: crypto.randomUUID(),
      ...r,
      subjectLabel: r.subjectId,
    }));
    space.updatedAt = new Date().toISOString();
    return HttpResponse.json(toMockSpaceDetail(space, resolveMockKbAccess(space)));
  }),

  http.post('/api/v1/kb/spaces/:spaceId/archive', ({ params }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    space.archivedAt = new Date().toISOString();
    return HttpResponse.json(toMockSpaceDetail(space, resolveMockKbAccess(space)));
  }),

  http.post('/api/v1/kb/spaces/:spaceId/restore', ({ params }) => {
    const space = getMockKbStore().spaces.find((s) => s.id === params.spaceId);
    if (!space) return kbMockError(404, ErrorCode.NOT_FOUND, 'Knowledge base not found');
    space.archivedAt = null;
    return HttpResponse.json(toMockSpaceDetail(space, resolveMockKbAccess(space)));
  }),

  http.get('/api/v1/kb/projects/:projectId', ({ params }) => {
    const projectId = String(params.projectId);
    const project = demoProjectRows.find((p) => p.id === projectId);
    const store = getMockKbStore();
    const own = store.spaces.find((s) => s.kind === 'project' && s.projectId === projectId);
    const linkedIds = store.projectLinks
      .filter((l) => l.projectId === projectId)
      .map((l) => l.spaceId);
    const linked = store.spaces
      .filter((s) => linkedIds.includes(s.id) && !s.archivedAt)
      .map((s) => toMockSpaceSummary(s, resolveMockKbAccess(s)));
    const archived = project?.status === 'archived';
    return HttpResponse.json({
      projectId,
      canManageProjectKb: !archived,
      projectArchived: archived,
      ownSpace: own ? toMockSpaceSummary(own, resolveMockKbAccess(own)) : null,
      linkedSpaces: linked,
    });
  }),

  http.post('/api/v1/kb/projects/:projectId/links', async ({ params, request }) => {
    const projectId = String(params.projectId);
    const parsed = linkProjectSpaceSchema.safeParse(await request.json());
    if (!parsed.success) return kbMockError(400, ErrorCode.VALIDATION_FAILED, 'Validation failed');
    const store = getMockKbStore();
    if (
      !store.projectLinks.some(
        (l) => l.projectId === projectId && l.spaceId === parsed.data.spaceId,
      )
    ) {
      store.projectLinks.push({ projectId, spaceId: parsed.data.spaceId });
    }
    const own = store.spaces.find((s) => s.kind === 'project' && s.projectId === projectId);
    const linkedIds = store.projectLinks
      .filter((l) => l.projectId === projectId)
      .map((l) => l.spaceId);
    return HttpResponse.json(
      {
        projectId,
        canManageProjectKb: true,
        projectArchived: false,
        ownSpace: own ? toMockSpaceSummary(own, resolveMockKbAccess(own)) : null,
        linkedSpaces: store.spaces
          .filter((s) => linkedIds.includes(s.id))
          .map((s) => toMockSpaceSummary(s, resolveMockKbAccess(s))),
      },
      { status: 201 },
    );
  }),

  http.delete('/api/v1/kb/projects/:projectId/links/:spaceId', ({ params }) => {
    const store = getMockKbStore();
    const idx = store.projectLinks.findIndex(
      (l) => l.projectId === params.projectId && l.spaceId === params.spaceId,
    );
    if (idx >= 0) store.projectLinks.splice(idx, 1);
    return new HttpResponse(null, { status: 204 });
  }),
];
