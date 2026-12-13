import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  Permission,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourceTypesController } from './resource-types.controller.js';
import { ResourceTypesRepository } from './resource-types.repository.js';
import { ResourceTypesService } from './resource-types.service.js';

/** Идентификаторы для тестовых типов ресурсов и полей. */
const TYPE_A = '00000000-0000-4000-8000-000000000011';
const TYPE_B = '00000000-0000-4000-8000-000000000012';
const FIELD_1 = '00000000-0000-4000-8000-0000000000f1';
const FIELD_2 = '00000000-0000-4000-8000-0000000000f2';
const USER_ID = '00000000-0000-4000-8000-000000000001';

/** Фабрика авторизованного пользователя. */
const makeUser = (permissions: string[] = [Permission.WORKFLOW_MANAGE]): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Админ',
  permissions,
});

/** Фабрика записи Prisma типа ресурса. */
function makeRow(patch: Record<string, unknown> = {}) {
  const now = new Date('2026-12-01T08:00:00.000Z');
  return {
    id: TYPE_A,
    code: null,
    customizedAt: now,
    catalogRevision: 1,
    name: 'Автомобили',
    icon: 'Car',
    color: 'blue',
    defaultScale: 'day',
    allowOpenEnded: true,
    allowQuantityPool: true,
    bookableInMeeting: false,
    requiresApproval: false,
    linkedResourceTypeId: null,
    linkedResourceOptional: true,
    formJson: { fields: [] },
    accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
    sortOrder: 10,
    archivedAt: null,
    createdById: USER_ID,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

describe('ResourceTypesService', () => {
  const repo = {
    findAll: vi.fn(),
    findById: vi.fn(),
    countActiveResourcesByType: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    hasActiveResources: vi.fn(),
    hasPoolResources: vi.fn(),
    hasActiveOpenEndedBookings: vi.fn(),
  };
  const access = {
    resolveActor: vi.fn(),
    viewerFor: vi.fn(),
  };
  const txObj = { tag: 'tx' };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)) };
  const events = { emit: vi.fn() };
  const cfRegistry = { lockRegistry: vi.fn(), syncPlaceBindings: vi.fn() };
  let service: ResourceTypesService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManageAll: true,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: true });
    repo.countActiveResourcesByType.mockResolvedValue(new Map([[TYPE_A, 3]]));
    events.emit.mockResolvedValue(undefined);
    cfRegistry.lockRegistry.mockResolvedValue(undefined);
    cfRegistry.syncPlaceBindings.mockResolvedValue(undefined);
    service = new ResourceTypesService(
      repo as never,
      access as never,
      txRunner as never,
      events as never,
      cfRegistry as never,
    );
  });

  it('list учитывает права просмотра архивных типов', async () => {
    repo.findAll.mockResolvedValue([makeRow()]);
    const res = await service.list(makeUser([]), true);
    expect(repo.findAll).toHaveBeenCalledWith({ includeArchived: false });
    expect(res.items[0]?.resourcesCount).toBe(3);

    await service.list(makeUser([Permission.WORKFLOW_MANAGE]), true);
    expect(repo.findAll).toHaveBeenCalledWith({ includeArchived: true });
  });

  it('create создаёт тип с формой, синхронизирует биндинги и эмитит событие', async () => {
    const form = { fields: [{ fieldId: FIELD_1, state: 'required' as const }] };
    repo.findById.mockResolvedValue(makeRow({ id: TYPE_B, linkedResourceTypeId: null }));
    repo.create.mockResolvedValue(makeRow({ formJson: form }));

    const dto = await service.create(makeUser(), {
      name: '  Авто  ',
      linkedResourceTypeId: TYPE_B,
      form,
    });
    expect(cfRegistry.lockRegistry).toHaveBeenCalledWith(txObj);
    expect(cfRegistry.syncPlaceBindings).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'resource_type' }),
      [FIELD_1],
      [],
      txObj,
    );
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.TYPE_CHANGED,
      { typeId: TYPE_A, change: 'created' },
      expect.any(Object),
    );
    expect(dto.name).toBe('Автомобили');
  });

  it('create перехватывает P2002 → RESOURCE_TYPE_NAME_TAKEN и пробрасывает прочие ошибки', async () => {
    repo.create.mockRejectedValueOnce({ code: 'P2002' });
    await expect(service.create(makeUser(), { name: 'Авто' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
    });
    repo.create.mockRejectedValueOnce(new Error('db_down'));
    await expect(service.create(makeUser(), { name: 'Авто' })).rejects.toThrow('db_down');
  });

  it('assertValidLinkedType отклоняет архив, самоссылку и циклы', async () => {
    repo.findById.mockResolvedValueOnce({ id: TYPE_B, archivedAt: new Date() });
    await expect(
      service.create(makeUser(), { name: 'А', linkedResourceTypeId: TYPE_B }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    repo.findById.mockResolvedValueOnce(makeRow({ id: TYPE_A }));
    await expect(
      service.update(makeUser(), TYPE_A, { linkedResourceTypeId: TYPE_A }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });

    repo.findById
      .mockResolvedValueOnce(makeRow({ id: TYPE_A }))
      .mockResolvedValueOnce(makeRow({ id: TYPE_B, linkedResourceTypeId: TYPE_A }));
    await expect(
      service.update(makeUser(), TYPE_A, { linkedResourceTypeId: TYPE_B }),
    ).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
  });

  it('update проверяет NOT_FOUND, RESOURCE_TYPE_IN_USE, синхронизирует form и обрабатывает P2002', async () => {
    repo.findById.mockResolvedValueOnce(null);
    await expect(service.update(makeUser(), TYPE_A, { name: 'Новое' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.findById.mockResolvedValue(
      makeRow({ formJson: { fields: [{ fieldId: FIELD_1, state: 'optional' }] } }),
    );
    repo.hasPoolResources.mockResolvedValueOnce(true);
    await expect(
      service.update(makeUser(), TYPE_A, { allowQuantityPool: false }),
    ).rejects.toMatchObject({ code: ErrorCode.RESOURCE_TYPE_IN_USE });

    repo.hasActiveOpenEndedBookings.mockResolvedValueOnce(true);
    await expect(
      service.update(makeUser(), TYPE_A, { allowOpenEnded: false }),
    ).rejects.toMatchObject({ code: ErrorCode.RESOURCE_TYPE_IN_USE });

    repo.update.mockRejectedValueOnce({ code: 'P2002' });
    await expect(service.update(makeUser(), TYPE_A, { name: 'Дубль' })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
    });

    repo.update.mockResolvedValueOnce(makeRow({ name: 'Обновлён' }));
    const res = await service.update(makeUser(), TYPE_A, {
      name: '  Обновлён ',
      form: { fields: [{ fieldId: FIELD_2, state: 'required' }] },
      icon: 'Truck',
      color: 'green',
      defaultScale: 'week',
      bookableInMeeting: true,
      requiresApproval: true,
      linkedResourceOptional: false,
      access: DEFAULT_RESOURCE_TYPE_ACCESS,
      sortOrder: 5,
    });
    expect(cfRegistry.syncPlaceBindings).toHaveBeenCalledWith(
      { kind: 'resource_type', id: TYPE_A },
      [FIELD_2],
      [FIELD_1],
      txObj,
    );
    expect(res.name).toBe('Обновлён');
  });

  it('archive и restore проверяют 404, IN_USE и P2002', async () => {
    repo.findById.mockResolvedValueOnce(null);
    await expect(service.archive(makeUser(), TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.findById.mockResolvedValueOnce(makeRow());
    repo.hasActiveResources.mockResolvedValueOnce(true);
    await expect(service.archive(makeUser(), TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_TYPE_IN_USE,
    });

    repo.findById.mockResolvedValueOnce(makeRow());
    repo.hasActiveResources.mockResolvedValueOnce(false);
    repo.update.mockResolvedValueOnce(makeRow({ archivedAt: new Date() }));
    const archived = await service.archive(makeUser(), TYPE_A);
    expect(archived.archivedAt).not.toBeNull();

    repo.findById.mockResolvedValueOnce(null);
    await expect(service.restore(makeUser(), TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.findById.mockResolvedValue(makeRow({ archivedAt: new Date() }));
    repo.update.mockRejectedValueOnce({ code: 'P2002' });
    await expect(service.restore(makeUser(), TYPE_A)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_TYPE_NAME_TAKEN,
    });

    repo.update.mockResolvedValueOnce(makeRow({ archivedAt: null }));
    const restored = await service.restore(makeUser(), TYPE_A);
    expect(restored.archivedAt).toBeNull();
  });
});

describe('ResourceTypesController', () => {
  it('делегирует все 5 методов в ResourceTypesService', async () => {
    const svc = {
      list: vi.fn().mockResolvedValue({ items: [] }),
      create: vi.fn().mockResolvedValue({ id: TYPE_A }),
      update: vi.fn().mockResolvedValue({ id: TYPE_A }),
      archive: vi.fn().mockResolvedValue({ id: TYPE_A }),
      restore: vi.fn().mockResolvedValue({ id: TYPE_A }),
    };
    const ctrl = new ResourceTypesController(svc as never);
    const user = makeUser();

    await ctrl.list({}, user);
    await ctrl.create({ name: 'Авто' }, user);
    await ctrl.update(TYPE_A, { name: 'Авто 2' }, user);
    await ctrl.archive(TYPE_A, user);
    await ctrl.restore(TYPE_A, user);

    expect(svc.list).toHaveBeenCalledWith(user, false);
    expect(svc.create).toHaveBeenCalledWith(user, { name: 'Авто' });
    expect(svc.update).toHaveBeenCalledWith(user, TYPE_A, { name: 'Авто 2' });
    expect(svc.archive).toHaveBeenCalledWith(user, TYPE_A);
    expect(svc.restore).toHaveBeenCalledWith(user, TYPE_A);
  });
});

describe('ResourceTypesRepository', () => {
  const prisma = {
    resourceType: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    resource: { groupBy: vi.fn(), findFirst: vi.fn() },
    resourceBooking: { findFirst: vi.fn() },
    $queryRaw: vi.fn(),
  };

  it('выполняет запросы к PrismaService и tx', async () => {
    vi.clearAllMocks();
    const repo = new ResourceTypesRepository(prisma as never);
    prisma.resourceType.findMany.mockResolvedValue([]);
    prisma.resourceType.findUnique.mockResolvedValue(null);
    prisma.resource.groupBy.mockResolvedValue([{ typeId: TYPE_A, _count: { _all: 4 } }]);
    prisma.resourceType.create.mockResolvedValue(makeRow());
    prisma.resourceType.update.mockResolvedValue(makeRow());
    prisma.resource.findFirst.mockResolvedValueOnce({ id: 'r1' }).mockResolvedValueOnce(null);
    prisma.resourceBooking.findFirst.mockResolvedValueOnce({ id: 'b1' });
    prisma.$queryRaw.mockResolvedValueOnce([{ count: 5n }]).mockResolvedValueOnce([]);

    await repo.findAll({ includeArchived: false, ids: [TYPE_A] });
    await repo.findById(TYPE_A);
    expect(await repo.countActiveResourcesByType()).toEqual(new Map([[TYPE_A, 4]]));
    await repo.create({ id: TYPE_A, name: 'А', createdById: USER_ID });
    await repo.update(TYPE_A, { name: 'Б' });
    expect(await repo.hasActiveResources(TYPE_A)).toBe(true);
    expect(await repo.hasPoolResources(TYPE_A)).toBe(false);
    expect(await repo.hasActiveOpenEndedBookings(TYPE_A)).toBe(true);
    expect(await repo.countBookingsWithField(FIELD_1)).toBe(5);
    expect(await repo.countBookingsWithField(FIELD_1)).toBe(0);

    const tx = {
      resourceType: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: TYPE_A,
            formJson: { fields: [{ kind: 'field', fieldId: FIELD_1, state: 'required' }] },
          },
          {
            id: TYPE_B,
            formJson: { fields: [{ kind: 'field', fieldId: FIELD_2, state: 'optional' }] },
          },
        ]),
        update: vi.fn().mockResolvedValue(makeRow()),
      },
    };
    const touched = await repo.removeFieldFromForms(FIELD_1, [TYPE_A, TYPE_B], tx as never);
    expect(touched).toEqual([TYPE_A]);
    expect(tx.resourceType.update).toHaveBeenCalledTimes(1);
  });
});
