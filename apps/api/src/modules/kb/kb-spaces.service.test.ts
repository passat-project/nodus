import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, KB_EVENTS, Permission } from '@nodus/contracts';

import { Prisma } from '../../generated/prisma/client.js';
import { KbProjectLinksService } from './kb-project-links.service.js';
import { KbSpacesMapper } from './kb-spaces.mapper.js';
import { KbSpacesService } from './kb-spaces.service.js';

/**
 * Юнит-тесты пространств БЗ, маппера и связей с проектами (#1208).
 */
describe('KbSpacesService, KbProjectLinksService и KbSpacesMapper', () => {
  const admin = {
    id: '00000000-0000-4000-8000-000000000001',
    permissions: [Permission.KB_SPACE_CREATE, Permission.KB_MANAGE_ALL],
  };
  const regular = { id: '00000000-0000-4000-8000-000000000002', permissions: [] };
  const spaceId = '00000000-0000-4000-8000-00000000b001';
  const projId = '00000000-0000-4000-8000-00000000c001';
  const roleId = '00000000-0000-4000-8000-00000000d001';
  const deptId = '00000000-0000-4000-8000-00000000e001';
  const now = new Date('2026-12-01T10:00:00.000Z');

  const makeSpaceRow = (overrides: Record<string, unknown> = {}) => ({
    id: spaceId,
    kind: 'corporate',
    projectId: null,
    name: 'Руководство',
    slug: 'rukovodstvo',
    description: 'Описание',
    icon: 'book-open',
    tone: 1,
    readMode: 'all',
    editMode: 'restricted',
    projectEditMode: 'participants',
    curatorId: admin.id,
    createdById: admin.id,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
    accessRules: [
      { id: 'r1', subjectKind: 'role', subjectId: roleId, level: 'edit' },
      { id: 'r2', subjectKind: 'department', subjectId: deptId, level: 'read' },
      { id: 'r3', subjectKind: 'user', subjectId: regular.id, level: 'read' },
    ],
    ...overrides,
  });

  const manageable = { canRead: true, canEdit: true, canManage: true, readOnlyReason: null };

  function buildFixture(
    overrides: {
      repo?: Record<string, unknown>;
      access?: Record<string, unknown>;
      users?: Record<string, unknown>;
    } = {},
  ) {
    const row = makeSpaceRow();
    const repo = {
      list: vi.fn().mockResolvedValue([row]),
      findById: vi.fn().mockResolvedValue(row),
      findByProjectId: vi.fn().mockResolvedValue(null),
      slugExists: vi.fn().mockResolvedValue(false),
      lockSpace: vi.fn().mockResolvedValue(true),
      create: vi.fn().mockResolvedValue(row),
      update: vi.fn().mockResolvedValue(row),
      replaceAccessRules: vi.fn().mockResolvedValue(row),
      countPublishedPagesBySpaces: vi.fn().mockResolvedValue(new Map([[spaceId, 4]])),
      findLinkedSpaces: vi.fn().mockResolvedValue([row]),
      upsertProjectLink: vi.fn().mockResolvedValue(undefined),
      deleteProjectLink: vi.fn().mockResolvedValue(1),
      ...overrides.repo,
    };
    const access = {
      resolveSpacesAccess: vi.fn().mockResolvedValue(new Map([[spaceId, manageable]])),
      resolveSpaceAccess: vi.fn().mockResolvedValue(manageable),
      assertSpaceReadable: vi.fn(),
      assertSpaceManageable: vi.fn(),
      resolveProjectKbRights: vi.fn().mockResolvedValue({
        visible: true,
        archived: false,
        canManage: true,
        projectName: 'Проект А',
      }),
      readableSpaceIds: vi.fn().mockResolvedValue([spaceId]),
      ...overrides.access,
    };
    const users = {
      findRefs: vi
        .fn()
        .mockImplementation(async (ids: string[]) =>
          ids.map((id) => ({ id, displayName: `Сотрудник ${id.slice(-4)}`, avatarUrl: null })),
        ),
      filterActiveUserIds: vi.fn().mockImplementation(async (ids: string[]) => [...ids]),
      ...overrides.users,
    };
    const projects = {
      refsFor: vi
        .fn()
        .mockResolvedValue([{ id: projId, code: 'ПР-1', name: 'Проект А', color: 1 }]),
    };
    const org = {
      departmentRefs: vi.fn().mockResolvedValue([{ id: deptId, name: 'ГИПы' }]),
    };
    const roles = {
      roleRefs: vi.fn().mockResolvedValue([{ id: roleId, name: 'Администратор' }]),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };

    const mapper = new KbSpacesMapper(
      repo as never,
      users as never,
      projects as never,
      org as never,
      roles as never,
    );
    const spaces = new KbSpacesService(
      repo as never,
      access as never,
      mapper,
      txRunner as never,
      eventBus as never,
      roles as never,
      org as never,
      users as never,
    );
    const links = new KbProjectLinksService(
      repo as never,
      access as never,
      mapper,
      txRunner as never,
      eventBus as never,
    );
    return { repo, access, users, projects, org, roles, eventBus, mapper, spaces, links };
  }

  it('listSpaces, getSpace и KbSpacesMapper фильтруют по правам и гидрируют правила доступа', async () => {
    const { spaces, mapper } = buildFixture();
    const list = await spaces.listSpaces(admin, { includeArchived: false });
    expect(list.items).toHaveLength(1);
    expect(list.items[0]!.pageCount).toBe(4);
    expect(await mapper.toSummaries([], new Map(), admin)).toEqual([]);

    const detail = await spaces.getSpace(admin, spaceId);
    expect(detail.accessRules).toHaveLength(3);
    expect(detail.accessRules.map((r) => r.subjectLabel)).toEqual([
      'Администратор',
      'ГИПы',
      expect.stringContaining('Сотрудник'),
    ]);
  });

  it('createSpace проверяет право kb.space.create, создаёт корпоративную и проектную БЗ, ловит P2002', async () => {
    const { spaces, repo, eventBus } = buildFixture();
    await expect(
      spaces.createSpace(regular, {
        kind: 'corporate',
        name: 'Запрещено',
        description: '',
        icon: 'book-open',
        tone: 1,
        readMode: 'all',
        editMode: 'restricted',
        projectEditMode: 'participants',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const corp = await spaces.createSpace(admin, {
      kind: 'corporate',
      name: 'Регламенты',
      description: 'Описание',
      icon: 'book-open',
      tone: 1,
      readMode: 'all',
      editMode: 'restricted',
      projectEditMode: 'participants',
      accessRules: [{ subjectKind: 'role', subjectId: roleId, level: 'edit' }],
    });
    expect(corp.id).toBe(spaceId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_CREATED,
      expect.anything(),
      expect.anything(),
    );

    repo.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '7' }),
    );
    await expect(
      spaces.createSpace(admin, {
        kind: 'project',
        projectId: projId,
        description: '',
        icon: 'folder-kanban',
        tone: 2,
        readMode: 'all',
        editMode: 'restricted',
        projectEditMode: 'participants',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.KB_PROJECT_SPACE_EXISTS });
  });

  it('updateSpace, replaceAccess, archiveSpace и restoreSpace обновляют данные и публикуют события', async () => {
    const { spaces, repo, eventBus } = buildFixture();
    await spaces.updateSpace(admin, spaceId, { name: 'Новое имя', curatorId: admin.id });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_UPDATED,
      expect.anything(),
      expect.anything(),
    );

    await spaces.replaceAccess(admin, spaceId, {
      readMode: 'restricted',
      editMode: 'restricted',
      rules: [{ subjectKind: 'department', subjectId: deptId, level: 'read' }],
    });
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_ACCESS_CHANGED,
      expect.anything(),
      expect.anything(),
    );

    await spaces.archiveSpace(admin, spaceId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_ARCHIVED,
      expect.anything(),
      expect.anything(),
    );

    await spaces.restoreSpace(admin, spaceId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_RESTORED,
      expect.anything(),
      expect.anything(),
    );

    repo.findById.mockResolvedValueOnce(makeSpaceRow({ kind: 'project', projectId: projId }));
    await expect(
      spaces.replaceAccess(admin, spaceId, { readMode: 'all', editMode: 'restricted', rules: [] }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('KbProjectLinksService: вкладка проекта, привязка/отвязка справочников и защита архивного проекта', async () => {
    const ownRow = makeSpaceRow({
      id: '00000000-0000-4000-8000-00000000b002',
      kind: 'project',
      projectId: projId,
    });
    const { links, access, eventBus } = buildFixture({
      repo: { findByProjectId: vi.fn().mockResolvedValue(ownRow) },
      access: {
        resolveSpacesAccess: vi.fn().mockResolvedValue(
          new Map([
            [ownRow.id, manageable],
            [spaceId, manageable],
          ]),
        ),
      },
    });

    const knowledge = await links.getProjectKnowledge(admin, projId);
    expect(knowledge.ownSpace?.id).toBe(ownRow.id);
    expect(knowledge.linkedSpaces).toHaveLength(1);

    await links.linkProjectSpace(admin, projId, spaceId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_LINKED,
      { spaceId, projectId: projId },
      expect.anything(),
    );

    await links.unlinkProjectSpace(admin, projId, spaceId);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      KB_EVENTS.SPACE_UNLINKED,
      { spaceId, projectId: projId },
      expect.anything(),
    );

    access.resolveProjectKbRights.mockResolvedValueOnce({
      visible: true,
      archived: true,
      canManage: false,
    });
    await expect(links.linkProjectSpace(admin, projId, spaceId)).rejects.toMatchObject({
      code: ErrorCode.KB_SPACE_READ_ONLY,
    });
  });
});
