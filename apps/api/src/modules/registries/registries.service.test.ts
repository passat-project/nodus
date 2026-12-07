import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REGISTRY_ACCESS, ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import type { TransactionRunner } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { RegistriesRepository, RegistryRecord } from './registries.repository.js';
import { RegistriesService } from './registries.service.js';
import type { RegistryAccessService } from './registry-access.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const REG_ID = '00000000-0000-4000-8000-000000000010';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const admin: AuthUser = {
  id: USER_ID,
  email: 'admin@nodus.by',
  displayName: 'Администратор',
  permissions: [Permission.WORKFLOW_MANAGE],
} as AuthUser;

const regularUser: AuthUser = {
  id: '00000000-0000-4000-8000-000000000002',
  email: 'user@nodus.by',
  displayName: 'Сотрудник',
  permissions: [],
} as AuthUser;

function makeRecord(overrides: Partial<RegistryRecord> = {}): RegistryRecord {
  return {
    id: REG_ID,
    name: 'Журнал учёта',
    description: null,
    icon: null,
    color: null,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: null,
    code: null,
    appendOnly: false,
    customizedAt: null,
    catalogRevision: 0,
    archivedAt: null,
    createdBy: USER_ID,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeDeps(records: RegistryRecord[] = [makeRecord()]) {
  const repo = {
    findAll: vi.fn(async () => records),
    findById: vi.fn(async (id: string) => records.find((r) => r.id === id) ?? null),
    findActiveByName: vi.fn(
      async (name: string, excludeId?: string) =>
        records.find(
          (r) => !r.archivedAt && r.name.toLowerCase() === name.toLowerCase() && r.id !== excludeId,
        ) ?? null,
    ),
    create: vi.fn(async (data: Record<string, unknown>) =>
      makeRecord({ ...(data as Partial<RegistryRecord>) }),
    ),
    update: vi.fn(async (id: string, patch: Record<string, unknown>) =>
      makeRecord({
        ...(records.find((r) => r.id === id) ?? {}),
        ...(patch as Partial<RegistryRecord>),
      }),
    ),
  };
  const access = {
    resolveActor: vi.fn(async (actor: AuthUser) => ({
      userId: actor.id,
      departmentId: null,
      roleIds: [],
      canManage: actor.permissions.includes(Permission.WORKFLOW_MANAGE),
    })),
    viewerAccessFor: vi.fn(
      (
        accessRaw: { view?: { mode?: string; userIds?: string[] } },
        actor: { userId: string; canManage: boolean },
      ) => {
        if (actor.canManage) {
          return {
            canView: true,
            canCreate: true,
            canEdit: true,
            canDelete: true,
            canManage: true,
          };
        }
        const canView =
          accessRaw?.view?.mode === 'all' ||
          Boolean(accessRaw?.view?.userIds?.includes(actor.userId));
        return {
          canView,
          canCreate: false,
          canEdit: false,
          canDelete: false,
          canManage: false,
        };
      },
    ),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
  const eventBus = { emit: vi.fn(async () => undefined) };

  const service = new RegistriesService(
    repo as unknown as RegistriesRepository,
    access as unknown as RegistryAccessService,
    txRunner as unknown as TransactionRunner,
    eventBus as unknown as EventBus,
  );
  return { service, repo, access, eventBus };
}

describe('RegistriesService (#636)', () => {
  it('accessSummary: настройщик всегда имеет доступ; обычный пользователь — только если есть реестр с правом view', async () => {
    const restricted = makeRecord({
      accessJson: {
        view: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        create: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        edit: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        delete: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
      } as never,
    });
    const { service } = makeDeps([restricted]);

    expect(await service.accessSummary(admin)).toEqual({ hasAnyAccess: true, canManage: true });
    expect(await service.accessSummary(regularUser)).toEqual({
      hasAnyAccess: false,
      canManage: false,
    });

    const open = makeRecord({
      accessJson: {
        ...DEFAULT_REGISTRY_ACCESS,
        view: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] },
      } as never,
    });
    const { service: openService } = makeDeps([open]);
    expect(await openService.accessSummary(regularUser)).toEqual({
      hasAnyAccess: true,
      canManage: false,
    });
  });

  it('getById: без права просмотра возвращает 404 REGISTRY_NOT_FOUND без оракула', async () => {
    const restricted = makeRecord({
      accessJson: {
        view: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        create: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        edit: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
        delete: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
      } as never,
    });
    const { service } = makeDeps([restricted]);
    await expect(service.getById(regularUser, REG_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });
  });

  it('create: дубликат имени активного реестра отвергается 409 REGISTRY_NAME_TAKEN', async () => {
    const { service } = makeDeps([makeRecord({ name: 'Справочник' })]);
    await expect(
      service.create(admin, {
        name: 'справочник',
      }),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_NAME_TAKEN, httpStatus: 409 });
  });

  it('create + archive: создаёт реестр и архивирует его с публикацией событий outbox', async () => {
    const { service, eventBus } = makeDeps([]);
    const created = await service.create(admin, {
      name: 'Реестр выдачи',
    });
    expect(created.name).toBe('Реестр выдачи');
    expect(created.viewer.canEdit).toBe(true);
    expect(created.viewer.canDelete).toBe(true);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);

    const { service: svc2, eventBus: bus2 } = makeDeps([makeRecord()]);
    const archived = await svc2.archive(admin, REG_ID);
    expect(archived.archivedAt).not.toBeNull();
    expect(bus2.emit).toHaveBeenCalledTimes(1);
  });

  it('list: фильтрует недоступные (fail-closed по умолчанию) и учитывает includeArchived только для canManage', async () => {
    const active = makeRecord({
      id: REG_ID,
      name: 'Активный',
      accessJson: {
        ...DEFAULT_REGISTRY_ACCESS,
        view: { mode: 'all', roleIds: [], departmentIds: [], userIds: [] },
      } as never,
    });
    const archived = makeRecord({
      id: '00000000-0000-4000-8000-000000000011',
      name: 'Архивный',
      archivedAt: NOW,
    });
    // Дефолтный DEFAULT_REGISTRY_ACCESS теперь fail-closed — обычный пользователь его не видит.
    const restricted = makeRecord({
      id: '00000000-0000-4000-8000-000000000012',
      accessJson: DEFAULT_REGISTRY_ACCESS as never,
    });
    const { service, repo } = makeDeps([active, restricted]);
    expect(await service.list(regularUser, { includeArchived: true })).toHaveLength(1);
    expect(repo.findAll).toHaveBeenLastCalledWith({ includeArchived: false });

    const { service: admSvc, repo: admRepo } = makeDeps([active, archived]);
    expect(await admSvc.list(admin, { includeArchived: true })).toHaveLength(2);
    expect(admRepo.findAll).toHaveBeenLastCalledWith({ includeArchived: true });
  });

  it('getById: 404 при отсутствии записи, архив виден только настройщику', async () => {
    const { service } = makeDeps([]);
    await expect(service.getById(admin, REG_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const { service: archSvc } = makeDeps([makeRecord({ archivedAt: NOW })]);
    await expect(archSvc.getById(regularUser, REG_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });
    expect((await archSvc.getById(admin, REG_ID)).archivedAt).toBe(NOW.toISOString());
  });

  it('update: обновляет метаданные, форму, права и проверяет 404/409', async () => {
    const { service: emptySvc } = makeDeps([]);
    await expect(emptySvc.update(admin, REG_ID, { name: 'Новое' })).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
      httpStatus: 404,
    });

    const other = makeRecord({ id: '00000000-0000-4000-8000-000000000011', name: 'Занято' });
    const { service, eventBus } = makeDeps([makeRecord(), other]);
    await expect(service.update(admin, REG_ID, { name: 'занято' })).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NAME_TAKEN,
      httpStatus: 409,
    });

    const updated = await service.update(admin, REG_ID, {
      name: 'Обновлённый',
      description: 'Описание',
      icon: 'table',
      color: '#112233',
      access: DEFAULT_REGISTRY_ACCESS,
      form: { fields: [] },
      titleFieldId: null,
    });
    expect(updated.name).toBe('Обновлённый');
    expect(updated.description).toBe('Описание');
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });

  it('archive + restore: проверяют 404, конфликт имени при восстановлении и сбрасывают archivedAt', async () => {
    const { service: missing } = makeDeps([]);
    await expect(missing.archive(admin, REG_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NOT_FOUND,
    });

    const archived = makeRecord({ name: 'Журнал', archivedAt: NOW });
    const conflict = makeRecord({ id: '00000000-0000-4000-8000-000000000011', name: 'Журнал' });
    const { service: conflictSvc } = makeDeps([archived, conflict]);
    await expect(conflictSvc.restore(admin, REG_ID)).rejects.toMatchObject({
      code: ErrorCode.REGISTRY_NAME_TAKEN,
      httpStatus: 409,
    });

    const { service: okSvc, eventBus } = makeDeps([archived]);
    const restored = await okSvc.restore(admin, REG_ID);
    expect(restored.archivedAt).toBeNull();
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
  });

  it('create/update: контролирует лимит maxRegistries (409) и привязку titleFieldId/form (422)', async () => {
    const { repo, access, eventBus } = makeDeps([makeRecord()]);
    const repoWithCount = { ...repo, countAll: vi.fn(async () => 200) };
    const cfRegistry = {
      definitions: vi.fn(async () => [{ id: '11111111-1111-4111-8111-111111111111' }]),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const svc = new RegistriesService(
      repoWithCount as unknown as RegistriesRepository,
      access as unknown as RegistryAccessService,
      txRunner as unknown as TransactionRunner,
      eventBus as unknown as EventBus,
      cfRegistry as never,
    );
    await expect(svc.create(admin, { name: 'Лишний' })).rejects.toMatchObject({ httpStatus: 409 });
    repoWithCount.countAll.mockResolvedValue(1);
    await expect(
      svc.create(admin, {
        name: 'С чужим полем',
        titleFieldId: '22222222-2222-4222-8222-222222222222',
      }),
    ).rejects.toMatchObject({ httpStatus: 422 });
    await expect(
      svc.update(admin, REG_ID, { titleFieldId: '22222222-2222-4222-8222-222222222222' }),
    ).rejects.toMatchObject({ httpStatus: 422 });
  });
});
