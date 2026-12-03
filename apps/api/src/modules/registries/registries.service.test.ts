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
    appendOnly: false,
    accessJson: DEFAULT_REGISTRY_ACCESS as never,
    formJson: { fields: [] } as never,
    titleFieldId: null,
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
        appendOnly: boolean,
      ) => {
        if (actor.canManage) {
          return {
            canView: true,
            canCreate: true,
            canEdit: !appendOnly,
            canVoid: true,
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
          canVoid: false,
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
        void: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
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
        void: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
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
        appendOnly: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.REGISTRY_NAME_TAKEN, httpStatus: 409 });
  });

  it('create + update + archive: создаёт реестр, обновляет appendOnly и архивирует с событиями outbox', async () => {
    const { service, eventBus } = makeDeps([]);
    const created = await service.create(admin, {
      name: 'Реестр выдачи',
      appendOnly: true,
    });
    expect(created.name).toBe('Реестр выдачи');
    expect(created.appendOnly).toBe(true);
    expect(created.viewer.canEdit).toBe(false);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);

    const { service: svc2, eventBus: bus2 } = makeDeps([makeRecord()]);
    const archived = await svc2.archive(admin, REG_ID);
    expect(archived.archivedAt).not.toBeNull();
    expect(bus2.emit).toHaveBeenCalledTimes(1);
  });
});
