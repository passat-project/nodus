import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { ResourcesController } from './resources.controller.js';
import { ResourcesRepository } from './resources.repository.js';

const RES_ID = '00000000-0000-4000-8000-000000000101';
const TYPE_ID = '00000000-0000-4000-8000-000000000011';
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OWNER_ID = '00000000-0000-4000-8000-000000000002';

const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Менеджер',
  permissions: [Permission.CALENDAR_MANAGE_ALL],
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
      resource: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(10),
        create: vi.fn().mockResolvedValue({ id: RES_ID }),
        update: vi.fn().mockResolvedValue({ id: RES_ID }),
      },
      $queryRaw: vi.fn().mockResolvedValue([{ resource_id: RES_ID, count: 2n }]),
    };
    const repo = new ResourcesRepository(prisma as never);

    await repo.findAll({
      typeId: TYPE_ID,
      status: 'available',
      ownerUserId: OWNER_ID,
      ids: [RES_ID],
    });
    await repo.findById(RES_ID);
    expect(await repo.countActive()).toBe(10);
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
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    expect(await repo.lockByIdsForUpdate([], tx as never)).toEqual([]);
    expect(await repo.lockByIdsForUpdate([RES_ID, RES_ID], tx as never)).toEqual([{ id: RES_ID }]);
    await repo.findActiveFutureBookings(RES_ID, new Date(), tx as never);
    await repo.findOverlappingPastBookings(RES_ID, new Date(), new Date(), tx as never);
    await repo.applySlotRepack([], tx as never);
    await repo.applySlotRepack([{ id: 'b1', slotIndex: 0 }], tx as never);
    expect(await repo.cancelBookingsWithChildren([], tx as never)).toBe(0);
    expect(await repo.cancelBookingsWithChildren(['b1'], tx as never)).toBe(1);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
    expect(tx.resourceBooking.updateMany).toHaveBeenCalledTimes(1);
  });
});
