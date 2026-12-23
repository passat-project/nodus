import { describe, expect, it, vi } from 'vitest';
import { Permission } from '@nodus/contracts';

import type { KbSpaceAccessRecord } from './kb-access.repository.js';
import { KbAudienceService } from './kb-audience.service.js';

/** Фабрика записи базы знаний для unit-тестов `KbAudienceService`. */
function makeSpace(patch: Partial<KbSpaceAccessRecord> = {}): KbSpaceAccessRecord {
  return {
    id: '00000000-0000-4000-8000-00000000b001',
    kind: 'corporate',
    projectId: null,
    name: 'База',
    readMode: 'all',
    editMode: 'restricted',
    projectEditMode: 'participants',
    curatorId: 'u-curator',
    isSystem: false,
    createdById: 'u-curator',
    archivedAt: null,
    accessRules: [],
    ...patch,
  };
}

/** Создаёт экземпляр `KbAudienceService` с моками портов. */
function makeService() {
  const roles = {
    holdersOf: vi.fn(async (perm: string) => {
      if (perm === Permission.KB_MANAGE_ALL) return [{ id: 'u-kb-admin', displayName: 'KB Admin' }];
      if (perm === Permission.PROJECT_VIEW_SECRET) {
        return [
          { id: 'u-secret-viewer', displayName: 'Secret Viewer' },
          { id: 'u-secret-manager', displayName: 'Secret Manager' },
        ];
      }
      if (perm === Permission.PROJECT_MANAGE) {
        return [
          { id: 'u-proj-admin', displayName: 'PM' },
          { id: 'u-secret-manager', displayName: 'Secret Manager' },
        ];
      }
      return [];
    }),
    memberIdsOfRoles: vi.fn().mockResolvedValue(['u-role-member']),
  };
  const users = {
    findIdsByDepartments: vi.fn().mockResolvedValue(['u-dept-member']),
  };
  const projects = {
    knowledgeStates: vi.fn().mockResolvedValue(new Map()),
    usersWithRoles: vi.fn().mockResolvedValue(['u-proj-editor']),
  };
  const projectChat = {
    roster: vi.fn().mockResolvedValue({ managerId: 'u-pm', memberIds: ['u-pm', 'u-member'] }),
  };
  const service = new KbAudienceService(
    roles as never,
    users as never,
    projects as never,
    projectChat as never,
  );
  return { service, roles, users, projects, projectChat };
}

describe('KbAudienceService (#1709)', () => {
  it('для открытой корпоративной БЗ выдаёт realtimeBroadcast, а для ограниченной — точную audience', async () => {
    const { service } = makeService();
    expect(await service.forSpace(makeSpace({ readMode: 'all' }), 'u-actor')).toEqual({
      realtimeBroadcast: true,
    });

    const restricted = makeSpace({
      readMode: 'restricted',
      accessRules: [
        { id: 'r1', subjectKind: 'user', subjectId: 'u-direct', level: 'read' },
        { id: 'r2', subjectKind: 'role', subjectId: 'role-1', level: 'edit' },
        { id: 'r3', subjectKind: 'department', subjectId: 'dept-1', level: 'read' },
      ],
    });
    const res = await service.forSpace(restricted, 'u-actor');
    expect(res.realtimeBroadcast).toBeUndefined();
    expect(res.audience).toEqual(
      expect.arrayContaining([
        'u-actor',
        'u-curator',
        'u-kb-admin',
        'u-direct',
        'u-role-member',
        'u-dept-member',
      ]),
    );
  });

  it('при смене доступа restricted→restricted объединяет старую и новую аудиторию, а all→restricted даёт broadcast', async () => {
    const { service } = makeService();
    const prev = makeSpace({
      readMode: 'restricted',
      accessRules: [{ id: 'r1', subjectKind: 'user', subjectId: 'u-old', level: 'read' }],
    });
    const next = makeSpace({
      readMode: 'restricted',
      accessRules: [{ id: 'r2', subjectKind: 'user', subjectId: 'u-new', level: 'read' }],
    });

    const res = await service.forSpace(next, 'u-actor', undefined, { previousSpace: prev });
    expect(res.realtimeBroadcast).toBeUndefined();
    expect(res.audience).toEqual(expect.arrayContaining(['u-old', 'u-new', 'u-actor']));

    const narrowed = await service.forSpace(next, 'u-actor', undefined, {
      previousSpace: makeSpace({ readMode: 'all' }),
    });
    expect(narrowed).toEqual({ realtimeBroadcast: true });
  });

  it('секретная проектная БЗ не течёт внешнему curatorId, kb.manage_all и чистому view_secret в черновиках', async () => {
    const { service, projects } = makeService();
    projects.knowledgeStates.mockResolvedValue(
      new Map([['p-secret', { status: 'active', visibility: 'secret', name: 'Секретный' }]]),
    );

    const secretSpace = makeSpace({
      kind: 'project',
      projectId: 'p-secret',
      curatorId: 'u-external-curator',
    });

    const spaceRes = await service.forSpace(secretSpace, 'u-pm');
    expect(spaceRes.realtimeBroadcast).toBeUndefined();
    expect(spaceRes.audience).toEqual(
      expect.arrayContaining(['u-pm', 'u-member', 'u-secret-viewer', 'u-secret-manager']),
    );
    expect(spaceRes.audience).not.toContain('u-external-curator');
    expect(spaceRes.audience).not.toContain('u-kb-admin');
    expect(spaceRes.audience).not.toContain('u-proj-admin');

    // Черновик в секретной проектной БЗ: исключённый автор и чистый `project.view_secret` не получают событие.
    const draftRes = await service.forPage(
      secretSpace,
      { status: 'draft', authorId: 'u-removed-author' },
      'u-proj-editor',
    );
    expect(draftRes.realtimeBroadcast).toBeUndefined();
    expect(draftRes.audience).toEqual(
      expect.arrayContaining(['u-proj-editor', 'u-secret-manager']),
    );
    expect(draftRes.audience).not.toContain('u-secret-viewer');
    expect(draftRes.audience).not.toContain('u-removed-author');
    expect(draftRes.audience).not.toContain('u-external-curator');
  });

  it('черновик и статья под чужим черновым предком не уходят в broadcast и не текут неавторизованным авторам', async () => {
    const { service } = makeService();
    const openSpace = makeSpace({
      readMode: 'all',
      editMode: 'restricted',
      accessRules: [
        { id: 'r1', subjectKind: 'user', subjectId: 'u-reader', level: 'read' },
        { id: 'r2', subjectKind: 'user', subjectId: 'u-editor', level: 'edit' },
      ],
    });

    const draftRes = await service.forPage(
      openSpace,
      { status: 'draft', authorId: 'u-author' },
      'u-editor',
    );
    expect(draftRes.realtimeBroadcast).toBeUndefined();
    expect(draftRes.audience).toEqual(
      expect.arrayContaining(['u-author', 'u-editor', 'u-curator', 'u-kb-admin']),
    );
    expect(draftRes.audience).not.toContain('u-reader');

    // Опубликованная статья автора A под черновым предком автора B: A не должен получать событие (404 на чтение).
    const hiddenParentRes = await service.forPage(
      openSpace,
      { status: 'published', authorId: 'u-child-author' },
      'u-editor',
      undefined,
      { ancestors: [{ status: 'draft', authorId: 'u-parent-author' }] },
    );
    expect(hiddenParentRes.realtimeBroadcast).toBeUndefined();
    expect(hiddenParentRes.audience).toContain('u-parent-author');
    expect(hiddenParentRes.audience).not.toContain('u-child-author');

    // Ограниченная БЗ: бывший автор без доступа на чтение не получает события черновика.
    const restrictedSpace = makeSpace({
      readMode: 'restricted',
      editMode: 'restricted',
      accessRules: [{ id: 'r2', subjectKind: 'user', subjectId: 'u-editor', level: 'edit' }],
    });
    const formerAuthorRes = await service.forPage(
      restrictedSpace,
      { status: 'draft', authorId: 'u-former-author' },
      'u-editor',
    );
    expect(formerAuthorRes.audience).not.toContain('u-former-author');
  });

  it('forProjectLink учитывает приватность и проекта, и подключаемой корпоративной БЗ', async () => {
    const { service, projects } = makeService();
    const publicCorp = makeSpace({ readMode: 'all' });
    const restrictedCorp = makeSpace({
      readMode: 'restricted',
      accessRules: [{ id: 'r1', subjectKind: 'user', subjectId: 'u-member', level: 'read' }],
    });

    // Открытый проект + открытая корпоративная БЗ → broadcast.
    projects.knowledgeStates.mockResolvedValueOnce(
      new Map([['p-open', { status: 'active', visibility: 'open', name: 'Открытый' }]]),
    );
    expect(await service.forProjectLink('p-open', publicCorp, 'u-pm')).toEqual({
      realtimeBroadcast: true,
    });

    // Открытый проект + ограниченная корпоративная БЗ → только читатели БЗ (не broadcast!).
    projects.knowledgeStates.mockResolvedValueOnce(
      new Map([['p-open', { status: 'active', visibility: 'open', name: 'Открытый' }]]),
    );
    const restrictedOnOpen = await service.forProjectLink('p-open', restrictedCorp, 'u-pm');
    expect(restrictedOnOpen.realtimeBroadcast).toBeUndefined();
    expect(restrictedOnOpen.audience).toEqual(
      expect.arrayContaining(['u-pm', 'u-member', 'u-curator', 'u-kb-admin']),
    );

    // Секретный проект + ограниченная БЗ → пересечение читателей БЗ и проекта (+ actor).
    projects.knowledgeStates.mockResolvedValueOnce(
      new Map([['p-secret', { status: 'active', visibility: 'secret', name: 'Секретный' }]]),
    );
    const restrictedOnSecret = await service.forProjectLink('p-secret', restrictedCorp, 'u-pm');
    expect(restrictedOnSecret.realtimeBroadcast).toBeUndefined();
    expect(restrictedOnSecret.audience).toEqual(expect.arrayContaining(['u-pm', 'u-member']));
    expect(restrictedOnSecret.audience).not.toContain('u-curator');
    expect(restrictedOnSecret.audience).not.toContain('u-kb-admin');
    expect(restrictedOnSecret.audience).not.toContain('u-secret-viewer');
  });
});
