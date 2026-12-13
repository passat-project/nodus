import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_RESOURCE_TYPE_ACCESS,
  ErrorCode,
  Permission,
  RESOURCE_EVENTS,
  type AuthUser,
} from '@nodus/contracts';

import { ResourcesController } from './resources.controller.js';
import { ResourcesRepository } from './resources.repository.js';
import { ResourcesService } from './resources.service.js';

/** Идентификаторы для тестовых ресурсов, типов и пользователей. */
const RES_ID = '00000000-0000-4000-8000-000000000101';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_ID = '00000000-0000-4000-8000-000000000002';

/** Фабрика авторизованного пользователя. */
const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Менеджер',
  permissions: [Permission.CALENDAR_MANAGE_ALL],
});

/** Фабрика записи Prisma типа ресурса. */
const makeType = (patch: Record<string, unknown> = {}) => ({
  id: TYPE_ID,
  allowQuantityPool: false,
  accessJson: DEFAULT_RESOURCE_TYPE_ACCESS,
  archivedAt: null,
  ...patch,
});

/** Фабрика записи Prisma ресурса. */
function makeResourceRow(patch: Record<string, unknown> = {}) {
  const now = new Date('2026-12-01T08:00:00.000Z');
  return {
    id: RES_ID,
    typeId: TYPE_ID,
    name: 'Skoda Octavia',
    subtitle: 'А123ВС',
    description: null,
    color: 'blue',
    quantity: 1,
    ownerUserId: OWNER_ID,
    status: 'available',
    statusReason: null,
    unavailableUntil: null,
    archivedAt: null,
    sortOrder: 100,
    createdById: USER_ID,
    createdAt: now,
    updatedAt: now,
    ...patch,
  };
}

describe('ResourcesService', () => {
  const repo = {
    findAll: vi.fn(),
    findById: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    lockByIdsForUpdate: vi.fn(),
    countActiveNowByResource: vi.fn(),
    findActiveFutureBookings: vi.fn(),
    applySlotRepack: vi.fn(),
    cancelBookingsWithChildren: vi.fn(),
  };
  const typesRepo = { findAll: vi.fn(), findById: vi.fn() };
  const access = { resolveActor: vi.fn(), viewerFor: vi.fn() };
  const txObj = { tag: 'tx' };
  const txRunner = {
    run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)),
    runRetryable: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(txObj)),
  };
  const events = { emit: vi.fn() };
  const users = { findRefs: vi.fn() };
  let service: ResourcesService;

  beforeEach(() => {
    vi.clearAllMocks();
    access.resolveActor.mockResolvedValue({
      userId: USER_ID,
      departmentId: null,
      roleIds: [],
      canManageAll: true,
    });
    access.viewerFor.mockReturnValue({ canBook: true, canManageResources: true });
    repo.countActiveNowByResource.mockResolvedValue(new Map([[RES_ID, 1]]));
    users.findRefs.mockResolvedValue([{ id: OWNER_ID, displayName: 'Водитель', avatarUrl: null }]);
    events.emit.mockResolvedValue(undefined);
    service = new ResourcesService(
      repo as never,
      typesRepo as never,
      access as never,
      txRunner as never,
      events as never,
      users as never,
    );
  });

  it('list возвращает ресурсы с гидрацией владельцев, availableNow и canManage', async () => {
    repo.findAll.mockResolvedValue([
      makeResourceRow({ quantity: 3 }),
      makeResourceRow({ id: 'r2', typeId: 'missing', ownerUserId: null }),
    ]);
    typesRepo.findAll.mockResolvedValue([makeType()]);

    const res = await service.list(makeUser(), { includeArchived: true });
    expect(res.items[0]?.owner?.displayName).toBe('Водитель');
    expect(res.items[0]?.availableNow).toBe(2);
    expect(res.items[1]?.canManage).toBe(true);
  });

  it('create проверяет 404 типа, 403 прав, RESOURCE_QUANTITY_NOT_ALLOWED и создаёт ресурс', async () => {
    typesRepo.findById.mockResolvedValueOnce(null);
    await expect(
      service.create(makeUser(), { typeId: TYPE_ID, name: 'Авто' }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    typesRepo.findById.mockResolvedValueOnce(makeType());
    access.viewerFor.mockReturnValueOnce({ canBook: true, canManageResources: false });
    await expect(
      service.create(makeUser(), { typeId: TYPE_ID, name: 'Авто' }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    typesRepo.findById.mockResolvedValueOnce(makeType({ allowQuantityPool: false }));
    await expect(
      service.create(makeUser(), { typeId: TYPE_ID, name: 'Авто', quantity: 2 }),
    ).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED,
    });

    typesRepo.findById.mockResolvedValueOnce(makeType({ allowQuantityPool: true }));
    repo.create.mockResolvedValueOnce(
      makeResourceRow({ quantity: 2, unavailableUntil: new Date('2026-12-10T00:00:00.000Z') }),
    );
    const dto = await service.create(makeUser(), {
      typeId: TYPE_ID,
      name: '  Skoda ',
      quantity: 2,
      ownerUserId: OWNER_ID,
      unavailableUntil: '2026-12-10T00:00:00.000Z',
    });
    expect(dto.availableNow).toBe(2);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.CHANGED,
      expect.objectContaining({ change: 'created' }),
      expect.any(Object),
    );
  });

  it('update проверяет 404/403/пул, переупаковывает слоты или бросает RESOURCE_CAPACITY_IN_USE', async () => {
    repo.lockByIdsForUpdate.mockResolvedValueOnce([]);
    await expect(service.update(makeUser(), RES_ID, { name: 'X' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.lockByIdsForUpdate.mockResolvedValue([{ id: RES_ID }]);
    repo.findById.mockResolvedValueOnce(null);
    await expect(service.update(makeUser(), RES_ID, { name: 'X' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    repo.findById.mockResolvedValue(makeResourceRow({ quantity: 3 }));
    typesRepo.findById.mockResolvedValueOnce(makeType({ allowQuantityPool: false }));
    access.viewerFor.mockReturnValueOnce({ canBook: true, canManageResources: false });
    await expect(service.update(makeUser(), RES_ID, { name: 'X' })).rejects.toMatchObject({
      code: ErrorCode.FORBIDDEN,
    });

    typesRepo.findById.mockResolvedValue(makeType({ allowQuantityPool: true }));
    const t1 = new Date('2026-12-05T09:00:00.000Z');
    const t2 = new Date('2026-12-05T11:00:00.000Z');
    repo.findActiveFutureBookings.mockResolvedValueOnce([
      { id: 'b1', startsAt: t1, endsAt: t2 },
      { id: 'b2', startsAt: t1, endsAt: t2 },
    ]);
    await expect(service.update(makeUser(), RES_ID, { quantity: 1 })).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_CAPACITY_IN_USE,
    });

    repo.findActiveFutureBookings.mockResolvedValueOnce([{ id: 'b1', startsAt: t1, endsAt: t2 }]);
    repo.update.mockResolvedValueOnce(makeResourceRow({ quantity: 2, ownerUserId: null }));
    const res = await service.update(makeUser(), RES_ID, {
      quantity: 2,
      status: 'maintenance',
      unavailableUntil: null,
    });
    expect(repo.applySlotRepack).toHaveBeenCalledWith([{ id: 'b1', slotIndex: 0 }], txObj);
    expect(res.quantity).toBe(2);
  });

  it('archive проверяет 409 без флага и отменяет активные брони при cancelFutureBookings=true', async () => {
    repo.lockByIdsForUpdate.mockResolvedValue([{ id: RES_ID }]);
    repo.findById.mockResolvedValue(makeResourceRow());
    typesRepo.findById.mockResolvedValue(makeType());

    const active = [
      {
        id: 'b1',
        startsAt: new Date('2026-12-05T09:00:00.000Z'),
        endsAt: null,
        holderUserId: USER_ID,
        createdById: USER_ID,
        title: 'Поездка',
        hideDetails: false,
        linkedParentBookingId: null,
      },
      {
        id: 'b-child',
        startsAt: new Date('2026-12-05T09:00:00.000Z'),
        endsAt: null,
        holderUserId: USER_ID,
        createdById: USER_ID,
        title: 'Дочерняя',
        hideDetails: false,
        linkedParentBookingId: 'b1',
      },
    ];
    repo.findActiveFutureBookings.mockResolvedValueOnce(active);
    await expect(service.archive(makeUser(), RES_ID, false)).rejects.toMatchObject({
      code: ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS,
    });

    repo.findActiveFutureBookings.mockResolvedValueOnce(active);
    repo.update.mockResolvedValueOnce(
      makeResourceRow({ status: 'archived', archivedAt: new Date() }),
    );
    const archived = await service.archive(makeUser(), RES_ID, true);
    expect(repo.cancelBookingsWithChildren).toHaveBeenCalledWith(['b1', 'b-child'], txObj);
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.BOOKING_CANCELLED,
      expect.objectContaining({ bookingId: 'b1' }),
      expect.any(Object),
    );
    expect(events.emit).toHaveBeenCalledWith(
      txObj,
      RESOURCE_EVENTS.CHANGED,
      expect.objectContaining({ change: 'archived' }),
      expect.any(Object),
    );
    expect(archived.status).toBe('archived');
  });
});

describe('ResourcesController', () => {
  it('делегирует все 4 метода в ResourcesService', async () => {
    const svc = {
      list: vi.fn().mockResolvedValue({ items: [] }),
      create: vi.fn().mockResolvedValue({ id: RES_ID }),
      update: vi.fn().mockResolvedValue({ id: RES_ID }),
      archive: vi.fn().mockResolvedValue({ id: RES_ID }),
    };
    const ctrl = new ResourcesController(svc as never);
    const user = makeUser();

    await ctrl.list({}, user);
    await ctrl.create({ typeId: TYPE_ID, name: 'Авто' }, user);
    await ctrl.update(RES_ID, { name: 'Авто 2' }, user);
    await ctrl.archive(RES_ID, {}, user);

    expect(svc.list).toHaveBeenCalledWith(user, {});
    expect(svc.create).toHaveBeenCalledWith(user, { typeId: TYPE_ID, name: 'Авто' });
    expect(svc.update).toHaveBeenCalledWith(user, RES_ID, { name: 'Авто 2' });
    expect(svc.archive).toHaveBeenCalledWith(user, RES_ID, false);
  });
});

describe('ResourcesRepository', () => {
  it('выполняет запросы каталога, блокировок FOR UPDATE и переупаковки слотов', async () => {
    const prisma = {
      resource: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
      $queryRaw: vi.fn(),
    };
    const repo = new ResourcesRepository(prisma as never);
    prisma.resource.findMany.mockResolvedValue([]);
    prisma.resource.findUnique.mockResolvedValue(null);
    prisma.resource.create.mockResolvedValue(makeResourceRow());
    prisma.resource.update.mockResolvedValue(makeResourceRow());
    prisma.$queryRaw.mockResolvedValue([{ resource_id: RES_ID, count: 2n }]);

    await repo.findAll({
      typeId: TYPE_ID,
      status: 'available',
      ownerUserId: OWNER_ID,
      ids: [RES_ID],
    });
    await repo.findById(RES_ID);
    await repo.create({ id: RES_ID, typeId: TYPE_ID, name: 'А', createdById: USER_ID });
    await repo.update(RES_ID, { name: 'Б' });
    expect(await repo.countActiveNowByResource([], new Date())).toEqual(new Map());
    expect(await repo.countActiveNowByResource([RES_ID], new Date())).toEqual(
      new Map([[RES_ID, 2]]),
    );

    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: RES_ID }]),
      $executeRaw: vi.fn().mockResolvedValue(1),
      resourceBooking: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn(),
        updateMany: vi.fn(),
      },
    };
    expect(await repo.lockByIdsForUpdate([], tx as never)).toEqual([]);
    expect(await repo.lockByIdsForUpdate([RES_ID, RES_ID], tx as never)).toEqual([{ id: RES_ID }]);
    await repo.findActiveFutureBookings(RES_ID, new Date(), tx as never);
    await repo.applySlotRepack([], tx as never);
    await repo.applySlotRepack([{ id: 'b1', slotIndex: 0 }], tx as never);
    await repo.cancelBookingsWithChildren([], tx as never);
    await repo.cancelBookingsWithChildren(['b1'], tx as never);
    expect(tx.resourceBooking.update).toHaveBeenCalledTimes(1);
    expect(tx.resourceBooking.updateMany).toHaveBeenCalledTimes(1);
  });
});
