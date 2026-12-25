import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { ResourceTypesController } from './resource-types.controller.js';
import { ResourceTypesRepository } from './resource-types.repository.js';

const TYPE_A = '00000000-0000-4000-8000-000000000011';
const TYPE_B = '00000000-0000-4000-8000-000000000012';
const FIELD_1 = '00000000-0000-4000-8000-0000000000f1';
const USER_ID = '00000000-0000-4000-8000-000000000001';

const makeUser = (): AuthUser => ({
  id: USER_ID,
  email: 'u@nodus.test',
  displayName: 'Админ',
  permissions: [Permission.WORKFLOW_MANAGE],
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
  it('выполняет запросы к PrismaService и tx', async () => {
    const prisma = {
      resourceType: {
        findMany: vi.fn().mockResolvedValue([]),
        findUnique: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(4),
        create: vi.fn().mockResolvedValue({ id: TYPE_A }),
        update: vi.fn().mockResolvedValue({ id: TYPE_A }),
      },
      resource: {
        groupBy: vi.fn().mockResolvedValue([{ typeId: TYPE_A, _count: { _all: 4 } }]),
        findFirst: vi.fn().mockResolvedValueOnce({ id: 'r1' }).mockResolvedValueOnce(null),
      },
      resourceBooking: { findFirst: vi.fn().mockResolvedValueOnce({ id: 'b1' }) },
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ count: 5n }])
        .mockResolvedValueOnce([]),
    };
    const repo = new ResourceTypesRepository(prisma as never);

    await repo.findAll({ includeArchived: false, ids: [TYPE_A] });
    await repo.findById(TYPE_A);
    expect(await repo.countActive()).toBe(4);
    expect(await repo.countActiveResourcesByType()).toEqual(new Map([[TYPE_A, 4]]));
    await repo.create({ id: TYPE_A, name: 'А', createdById: USER_ID });
    await repo.update(TYPE_A, { name: 'Б' });
    expect(await repo.hasActiveResources(TYPE_A)).toBe(true);
    expect(await repo.hasPoolResources(TYPE_A)).toBe(false);
    expect(await repo.hasActiveOpenEndedBookings(TYPE_A)).toBe(true);
    expect(await repo.countBookingsWithField(FIELD_1)).toBe(5);
    expect(await repo.countBookingsWithField(FIELD_1)).toBe(0);

    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ id: TYPE_A }]),
      $executeRaw: vi.fn().mockResolvedValue(0),
      resourceType: {
        findFirst: vi.fn().mockResolvedValueOnce({ id: TYPE_B }),
      },
    };
    const touched = await repo.removeFieldFromForms(FIELD_1, [TYPE_A, TYPE_B], tx as never);
    expect(touched).toEqual([TYPE_A]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(await repo.removeFieldFromForms(FIELD_1, [], tx as never)).toEqual([]);
    await repo.lockGraphAdvisory(tx as never);
    await repo.lockByIdsForUpdate([TYPE_A], tx as never);
    await repo.lockByIdsForShare([TYPE_A], tx as never);
    expect(await repo.hasActiveReferencingTypes(TYPE_A, tx as never)).toBe(true);
  });
});
