import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { SavedViewReaderProvider } from './ports/saved-view-reader.provider.js';
import { SavedViewsService } from './saved-views.service.js';
import { ViewsController } from './views.controller.js';

const OWNER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_ID = '00000000-0000-4000-8000-000000000002';
const PROJECT_OPEN = '00000000-0000-4000-8000-000000000010';
const PROJECT_SECRET = '00000000-0000-4000-8000-000000000011';
const TYPE_VISIBLE = '00000000-0000-4000-8000-000000000020';
const TYPE_HIDDEN = '00000000-0000-4000-8000-000000000021';
const REG_VISIBLE = '00000000-0000-4000-8000-000000000030';

const OWNER: AuthUser = {
  id: OWNER_ID,
  email: 'o@nodus.by',
  displayName: 'Owner',
  permissions: [],
};
const OTHER: AuthUser = {
  id: OTHER_ID,
  email: 'x@nodus.by',
  displayName: 'Other',
  permissions: [],
};
const ADMIN: AuthUser = {
  id: OTHER_ID,
  email: 'a@nodus.by',
  displayName: 'Admin',
  permissions: [Permission.WORKFLOW_MANAGE],
};

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000100',
    entity: 'task',
    scopeKind: 'journal',
    scopeJson: { kind: 'journal' },
    projectId: null,
    typeId: null,
    registryId: null,
    level: 'personal',
    ownerId: OWNER_ID,
    name: 'Мой список',
    configJson: {},
    isDefault: false,
    createdBy: OWNER_ID,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    updatedAt: new Date('2026-12-01T10:00:00.000Z'),
    ...overrides,
  };
}

function setup() {
  const repo = {
    findById: vi.fn(),
    personalOf: vi.fn(async (): Promise<ReturnType<typeof makeRow>[]> => []),
    allTypeDefaults: vi.fn(async (): Promise<ReturnType<typeof makeRow>[]> => []),
  };
  const projects = {
    rolesIn: vi.fn(async () => ({})),
    freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [PROJECT_OPEN] })),
  };
  const catalog = {
    typeById: vi.fn(async (id: string) =>
      id === TYPE_VISIBLE
        ? { id, archivedAt: null }
        : id === TYPE_HIDDEN
          ? { id, archivedAt: null }
          : null,
    ),
    isTypeVisibleFor: vi.fn(async (id: string) => id === TYPE_VISIBLE),
  };
  const registries = {
    canViewRegistry: vi.fn(async (id: string) => id === REG_VISIBLE),
  };
  const service = new SavedViewsService(
    repo as never,
    projects as never,
    catalog as never,
    registries as never,
  );
  return { service, repo, projects, catalog, registries };
}

describe('SavedViewsService: чтение и каталог для вкладок карточки (#637)', () => {
  it('getById: владелец видит свой личный список, чужой получает 404 без оракула', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(makeRow());
    const own = await service.getById(OWNER, 'v1');
    expect(own.name).toBe('Мой список');

    await expect(service.getById(OTHER, 'v1')).rejects.toThrow(/not found/i);
    expect(await service.canViewById(OTHER, 'v1')).toBe(false);
  });

  it('getById: проектный список скрытого проекта → 404, открытого → 200', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(
      makeRow({ level: 'project', scopeKind: 'project', projectId: PROJECT_SECRET, ownerId: null }),
    );
    await expect(service.getById(OTHER, 'v2')).rejects.toThrow(/not found/i);

    repo.findById.mockResolvedValue(
      makeRow({ level: 'project', scopeKind: 'project', projectId: PROJECT_OPEN, ownerId: null }),
    );
    expect((await service.getById(OTHER, 'v2')).id).toBeDefined();
  });

  it('getById: type_default невидимого типа → 404 обычному, 200 админу workflow.manage', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(
      makeRow({
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_HIDDEN,
        ownerId: null,
      }),
    );
    await expect(service.getById(OTHER, 'v3')).rejects.toThrow(/not found/i);
    expect((await service.getById(ADMIN, 'v3')).id).toBeDefined();
  });

  it('list catalog: возвращает только видимые type_default и личные списки (без registry_row)', async () => {
    const { service, repo } = setup();
    repo.allTypeDefaults.mockResolvedValue([
      makeRow({
        id: 'td-ok',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_VISIBLE,
        ownerId: null,
      }),
      makeRow({
        id: 'td-no',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_HIDDEN,
        ownerId: null,
      }),
      makeRow({
        id: 'td-reg',
        entity: 'registry_row',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_VISIBLE,
        ownerId: null,
      }),
    ]);
    repo.personalOf.mockResolvedValue([
      makeRow({ id: 'p-task', entity: 'task' }),
      makeRow({ id: 'p-reg', entity: 'registry_row' }),
    ]);
    const catalog = await service.list(OWNER, { kind: 'catalog' });
    expect(catalog.map((v) => v.id)).toEqual(['td-ok', 'p-task']);
  });

  it('canViewById: личный в проекте/реестре, несуществующий и SavedViewReaderProvider + ViewsController', async () => {
    const { service, repo } = setup();
    repo.findById.mockResolvedValue(null);
    expect(await service.canViewById(OWNER, 'missing')).toBe(false);

    repo.findById.mockResolvedValue(
      makeRow({ level: 'personal', scopeKind: 'project', projectId: PROJECT_OPEN }),
    );
    expect(await service.canViewById(OWNER, 'v-proj')).toBe(true);

    repo.findById.mockResolvedValue(
      makeRow({ level: 'personal', scopeKind: 'registry', registryId: REG_VISIBLE }),
    );
    expect(await service.canViewById(OWNER, 'v-reg')).toBe(true);

    repo.findById.mockResolvedValue(
      makeRow({ level: 'personal', scopeKind: 'registry', registryId: 'other-reg' }),
    );
    expect(await service.canViewById(OWNER, 'v-reg-no')).toBe(false);

    const provider = new SavedViewReaderProvider(service);
    expect(await provider.canView('v-reg-no', OWNER)).toBe(false);

    const ctrl = new ViewsController(service, {} as never);
    repo.findById.mockResolvedValue(makeRow());
    expect((await ctrl.getById(OWNER, 'v1')).name).toBe('Мой список');
    expect(await ctrl.list(OWNER, { catalog: 'true' })).toEqual([]);
  });

  it('security: project.manage без видимости секретного проекта получает 404 (Т1) и fail-closed без isTypeVisibleFor', async () => {
    const { service, repo } = setup();
    const projectManager: AuthUser = {
      id: OTHER_ID,
      email: 'pm@nodus.by',
      displayName: 'PM',
      permissions: [Permission.PROJECT_MANAGE],
    };
    repo.findById.mockResolvedValue(
      makeRow({ level: 'project', scopeKind: 'project', projectId: PROJECT_SECRET, ownerId: null }),
    );
    await expect(service.getById(projectManager, 'v-sec')).rejects.toThrow(/not found/i);
    expect(await service.canViewById(projectManager, 'v-sec')).toBe(false);

    // Несогласованная личная строка без projectId/registryId → fail-closed (false).
    repo.findById.mockResolvedValue(
      makeRow({ level: 'personal', scopeKind: 'project', projectId: null }),
    );
    expect(await service.canViewById(OWNER, 'v-broken')).toBe(false);

    // Отсутствие isTypeVisibleFor на порту каталога → fail-closed (false) для не-админа.
    const noVisService = new SavedViewsService(
      repo as never,
      {
        rolesIn: vi.fn(async () => ({})),
        freshViewScopeFor: vi.fn(async () => ({ visibleProjectIds: [] })),
      } as never,
      { typeById: vi.fn(async () => ({ id: TYPE_VISIBLE, archivedAt: null })) } as never,
    );
    repo.findById.mockResolvedValue(
      makeRow({
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_VISIBLE,
        ownerId: null,
      }),
    );
    expect(await noVisService.canViewById(OTHER, 'v-td')).toBe(false);
    repo.allTypeDefaults.mockResolvedValue([
      makeRow({
        id: 'td-1',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: TYPE_VISIBLE,
        ownerId: null,
      }),
    ]);
    expect(await noVisService.list(OTHER, { kind: 'catalog' })).toEqual([]);
  });

  it('listCatalog: включает type_default активного типа проекта и скрывает неактивный (CR-3)', async () => {
    const { service, repo, projects } = setup();
    const activeProjectType = '00000000-0000-4000-8000-000000000040';
    const archivedProjectType = '00000000-0000-4000-8000-000000000041';
    (projects as Record<string, unknown>).isProjectTypeActive = vi.fn(
      async (id: string) => id === activeProjectType,
    );
    repo.allTypeDefaults.mockResolvedValue([
      makeRow({
        id: 'pt-active',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: activeProjectType,
        ownerId: null,
        name: 'Сметы',
      }),
      makeRow({
        id: 'pt-archived',
        level: 'type_default',
        scopeKind: 'type_default',
        typeId: archivedProjectType,
        ownerId: null,
        name: 'Архивный',
      }),
    ]);

    const items = await service.list(OTHER, { kind: 'catalog' });
    expect(items.map((v) => v.id)).toEqual(['pt-active']);
  });
});
