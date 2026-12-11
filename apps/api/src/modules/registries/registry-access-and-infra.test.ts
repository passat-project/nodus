import { describe, expect, it, vi } from 'vitest';
import {
  CUSTOM_FIELD_EVENTS,
  DEFAULT_REGISTRY_ACCESS,
  Permission,
  RESTRICTED_REGISTRY_ACCESS,
  type AuthUser,
  type DomainEvent,
} from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import type { OrgStructureReader } from '../../core/ports/org-structure.port.js';
import type { RoleMembershipReader } from '../../core/ports/role-membership.port.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type { TaskRefReader } from '../tasks/ports/task-ref-reader.port.js';
import { RegistryFieldDeletedHandler } from './events/registry-field-deleted.handler.js';
import { RegistriesController } from './registries.controller.js';
import { RegistriesRepository } from './registries.repository.js';
import type { RegistriesService } from './registries.service.js';
import { parseRegistryAccess, RegistryAccessService } from './registry-access.service.js';
import type { RegistryRowsQueryService } from './registry-rows-query.service.js';
import { RegistryRowsController } from './registry-rows.controller.js';
import type { RegistryRowsRepository } from './registry-rows.repository.js';
import type { RegistryRowsService } from './registry-rows.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const REG_ID = '00000000-0000-4000-8000-000000000010';
const ROW_ID = '00000000-0000-4000-8000-000000000020';
const FIELD_ID = '00000000-0000-4000-8000-000000000101';
const PROJ_ID = '00000000-0000-4000-8000-000000000030';
const TASK_ID = '00000000-0000-4000-8000-000000000040';

const user: AuthUser = {
  id: USER_ID,
  email: 'u@nodus.by',
  displayName: 'Иван',
  permissions: [],
} as AuthUser;

describe('RegistryAccessService (#636)', () => {
  it('parseRegistryAccess возвращает fail-closed для битого JSON и исходный объект для валидного', () => {
    expect(parseRegistryAccess({ invalid: true })).toEqual(RESTRICTED_REGISTRY_ACCESS);
    expect(parseRegistryAccess(DEFAULT_REGISTRY_ACCESS)).toEqual(DEFAULT_REGISTRY_ACCESS);
  });

  it('resolveActor, viewerAccessFor, resolveVisibilityFilter и isRowContextVisible работают корректно', async () => {
    const roles = { effectiveRoleIds: vi.fn(async () => ['r1']) };
    const org = { departmentOf: vi.fn(async () => 'd1') };
    const projects = {
      viewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [PROJ_ID] })),
      freshViewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [] })),
    };
    const tasks = {
      visibleFor: vi.fn(async (id: string) => id !== TASK_ID),
      visibleForMany: vi.fn(
        async (ids: readonly string[]) => new Set(ids.filter((id) => id !== TASK_ID)),
      ),
    };
    const rowsRepo = {
      distinctContextIds: vi.fn(async () => ({
        taskIds: [TASK_ID],
        letterIds: [],
        orphanNodeIds: [],
      })),
    };
    const svc = new RegistryAccessService(
      roles as unknown as RoleMembershipReader,
      org as unknown as OrgStructureReader,
      projects as unknown as ProjectReader,
      tasks as unknown as TaskRefReader,
      undefined,
      undefined,
      rowsRepo as never,
    );

    const actor = await svc.resolveActor({
      id: USER_ID,
      permissions: [Permission.WORKFLOW_MANAGE],
    });
    expect(actor).toEqual({
      userId: USER_ID,
      departmentId: 'd1',
      roleIds: ['r1'],
      canManage: true,
    });
    expect(svc.viewerAccessFor(DEFAULT_REGISTRY_ACCESS, actor).canManage).toBe(true);

    expect(await svc.resolveVisibilityFilter(user, { registryId: REG_ID })).toEqual({
      hiddenProjectIds: [PROJ_ID],
      hiddenTaskIds: [TASK_ID],
      hiddenLetterIds: [],
      hiddenNodeIds: [],
    });
    expect(await svc.resolveVisibilityFilter(user, { registryId: REG_ID, fresh: true })).toEqual({
      hiddenProjectIds: [],
      hiddenTaskIds: [TASK_ID],
      hiddenLetterIds: [],
      hiddenNodeIds: [],
    });

    expect(await svc.isRowContextVisible({ projectId: PROJ_ID, taskId: null }, user)).toBe(false);
    expect(
      await svc.isRowContextVisible({ projectId: PROJ_ID, taskId: null }, user, { fresh: true }),
    ).toBe(true);
    expect(await svc.isRowContextVisible({ projectId: null, taskId: TASK_ID }, user)).toBe(false);
    expect(await svc.isRowContextVisible({ projectId: null, taskId: 'ok-task' }, user)).toBe(true);
  });

  it('PERF-03 + PERF-06: кэширует resolveVisibilityFilter (single-flight + invalidateCache) и фильтрует строки батчем без N+1', async () => {
    const roles = { effectiveRoleIds: vi.fn(async () => []) };
    const org = { departmentOf: vi.fn(async () => null) };
    const projects = {
      viewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [PROJ_ID] })),
      freshViewScopeFor: vi.fn(async () => ({ hiddenProjectIds: [] })),
    };
    const tasks = {
      visibleForMany: vi.fn(
        async (ids: readonly string[]) => new Set(ids.filter((id) => id !== TASK_ID)),
      ),
      visibleFor: vi.fn(async () => true),
    };
    const rowsRepo = {
      distinctContextIds: vi.fn(async () => ({
        taskIds: [TASK_ID, 't-ok'],
        letterIds: [],
        orphanNodeIds: [],
      })),
    };
    const svc = new RegistryAccessService(
      roles as unknown as RoleMembershipReader,
      org as unknown as OrgStructureReader,
      projects as unknown as ProjectReader,
      tasks as unknown as TaskRefReader,
      undefined,
      undefined,
      rowsRepo as unknown as RegistryRowsRepository,
    );

    // Параллельные запросы (list + totals + groups) делят один single-flight расчёт.
    const [f1, f2] = await Promise.all([
      svc.resolveVisibilityFilter(user, { registryId: REG_ID }),
      svc.resolveVisibilityFilter(user, { registryId: REG_ID }),
    ]);
    expect(f1).toEqual(f2);
    expect(rowsRepo.distinctContextIds).toHaveBeenCalledTimes(1);

    svc.invalidateCache(REG_ID);
    await svc.resolveVisibilityFilter(user, { registryId: REG_ID });
    expect(rowsRepo.distinctContextIds).toHaveBeenCalledTimes(2);

    // Батчевая фильтрация видимости строк без N+1.
    const visible = await svc.filterVisibleRows(
      [
        { id: 'r1', projectId: PROJ_ID, taskId: null },
        { id: 'r2', projectId: null, taskId: TASK_ID },
        { id: 'r3', projectId: null, taskId: 't-ok' },
      ],
      user,
    );
    expect(visible.map((r) => r.id)).toEqual(['r3']);
    expect(tasks.visibleFor).not.toHaveBeenCalled();
  });
});

describe('RegistriesRepository (#636)', () => {
  it('findAll, findById, findActiveByName, create, update и removeFieldFromForms вызывают Prisma', async () => {
    const registry = {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(async () => null),
      findFirst: vi.fn(async () => null),
      create: vi.fn(async ({ data }: { data: unknown }) => data),
      update: vi.fn(async ({ where, data }: { where: unknown; data: unknown }) => ({
        where,
        data,
      })),
    };
    const prisma = { registry } as unknown as PrismaService;
    const repo = new RegistriesRepository(prisma);

    await repo.findAll();
    expect(registry.findMany).toHaveBeenCalledWith({
      where: { archivedAt: null },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    await repo.findAll({ includeArchived: true, ids: [REG_ID] });
    expect(registry.findMany).toHaveBeenLastCalledWith({
      where: { id: { in: [REG_ID] } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });

    await repo.findById(REG_ID);
    await repo.findActiveByName('Журнал', REG_ID);
    await repo.create({
      id: REG_ID,
      name: 'Журнал',
      description: null,
      icon: null,
      color: null,
      accessJson: {},
      formJson: { fields: [] },
      titleFieldId: null,
      createdBy: USER_ID,
    });
    await repo.update(REG_ID, { name: 'Новый' });
    expect(registry.findUnique).toHaveBeenCalledTimes(1);
    expect(registry.findFirst).toHaveBeenCalledTimes(1);
    expect(registry.create).toHaveBeenCalledTimes(1);
    expect(registry.update).toHaveBeenCalledTimes(1);

    // Проверка очистки слота поля и titleFieldId в removeFieldFromForms.
    const txRegistry = {
      findMany: vi.fn(async () => [
        {
          id: REG_ID,
          formJson: { fields: [{ fieldId: FIELD_ID }, { fieldId: 'keep' }] },
          titleFieldId: FIELD_ID,
        },
        { id: 'r2', formJson: { fields: [{ fieldId: 'other' }] }, titleFieldId: null },
      ]),
      update: vi.fn(async () => ({})),
    };
    await repo.removeFieldFromForms(FIELD_ID, [REG_ID, 'r2'], {
      registry: txRegistry,
    } as unknown as TransactionClient);
    expect(txRegistry.update).toHaveBeenCalledTimes(1);
    expect(txRegistry.update).toHaveBeenCalledWith({
      where: { id: REG_ID },
      data: { formJson: { fields: [{ fieldId: 'keep' }] }, titleFieldId: null },
    });
  });
});

describe('RegistryFieldDeletedHandler (#636)', () => {
  it('реагирует только на change=deleted и удаляет ключ атрибута в транзакции', async () => {
    const rows = { removeFieldKey: vi.fn(async () => 2) };
    const txRunner = {
      run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true })),
    };
    const handler = new RegistryFieldDeletedHandler(
      rows as unknown as RegistryRowsRepository,
      txRunner as unknown as TransactionRunner,
    );

    await handler.handle({
      type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      payload: { definitionId: FIELD_ID, change: 'updated' },
    } as unknown as DomainEvent<Record<string, unknown>>);
    expect(rows.removeFieldKey).not.toHaveBeenCalled();

    await handler.handle({
      type: CUSTOM_FIELD_EVENTS.DEFINITION_CHANGED,
      payload: { definitionId: FIELD_ID, change: 'deleted' },
    } as unknown as DomainEvent<Record<string, unknown>>);
    expect(rows.removeFieldKey).toHaveBeenCalledWith(FIELD_ID, { tx: true });
  });
});

describe('RegistriesController & RegistryRowsController (#636)', () => {
  it('делегируют вызовы в соответствующие сервисы', async () => {
    const regSvc = {
      accessSummary: vi.fn(async () => ({ hasAnyAccess: true, canManage: true })),
      list: vi.fn(async () => []),
      getById: vi.fn(async () => ({ id: REG_ID })),
      create: vi.fn(async () => ({ id: REG_ID })),
      update: vi.fn(async () => ({ id: REG_ID })),
      archive: vi.fn(async () => ({ id: REG_ID })),
      restore: vi.fn(async () => ({ id: REG_ID })),
    };
    const regCtrl = new RegistriesController(regSvc as unknown as RegistriesService);
    await regCtrl.accessSummary(user);
    await regCtrl.list(user, { includeArchived: true });
    await regCtrl.getById(user, REG_ID);
    await regCtrl.create(user, { name: 'Журнал' });
    await regCtrl.update(user, REG_ID, { name: 'Новое имя' });
    await regCtrl.archive(user, REG_ID);
    await regCtrl.restore(user, REG_ID);
    expect(regSvc.list).toHaveBeenCalledWith(user, { includeArchived: true });
    expect(regSvc.restore).toHaveBeenCalledWith(user, REG_ID);

    const querySvc = {
      lookup: vi.fn(async () => ({ items: [] })),
      list: vi.fn(async () => ({ items: [], nextCursor: null })),
      getById: vi.fn(async () => ({ id: ROW_ID })),
    };
    const rowsSvc = {
      create: vi.fn(async () => ({ id: ROW_ID })),
      update: vi.fn(async () => ({ id: ROW_ID })),
      deleteRow: vi.fn(async () => undefined),
    };
    const rowsCtrl = new RegistryRowsController(
      querySvc as unknown as RegistryRowsQueryService,
      rowsSvc as unknown as RegistryRowsService,
    );
    await rowsCtrl.lookup(user, REG_ID, { limit: 10 });
    await rowsCtrl.list(user, REG_ID, { limit: 20 } as never);
    await rowsCtrl.getById(user, REG_ID, ROW_ID);
    await rowsCtrl.create(user, REG_ID, { customFields: {}, confirmEmptyNumberParts: false });
    await rowsCtrl.update(user, REG_ID, ROW_ID, { customFields: {} });
    await rowsCtrl.deleteRow(user, REG_ID, ROW_ID);
    expect(querySvc.lookup).toHaveBeenCalledWith(user, REG_ID, { limit: 10 });
    expect(rowsSvc.deleteRow).toHaveBeenCalledWith(user, REG_ID, ROW_ID);
  });
});
