import {
  ErrorCode,
  type CreateResourceBody,
  type Resource,
  type UpdateResourceBody,
} from '@nodus/contracts';

import {
  MockResourceError,
  intervalsOverlap,
  type MockActor,
  type MockResourcesState,
} from './resources-mock-seed.js';

/** Список ресурсов с расчётом `activeBookingsCount` и `availableNow`. */
export function listMockResources(
  state: MockResourcesState,
  actor: MockActor,
  filter?: { typeId?: string; includeArchived?: boolean },
): Resource[] {
  const nowIso = new Date().toISOString();
  const nowEnd = new Date(Date.parse(nowIso) + 1000).toISOString();
  return state.resources
    .filter((r) => (filter?.includeArchived ? true : r.status !== 'archived'))
    .filter((r) => (!filter?.typeId ? true : r.typeId === filter.typeId))
    .map((r) => {
      const activeNow = state.bookings.filter(
        (b) =>
          b.resourceId === r.id &&
          (b.status === 'pending' || b.status === 'confirmed') &&
          intervalsOverlap(b.startsAt, b.endsAt, nowIso, nowEnd),
      ).length;
      return {
        ...r,
        activeBookingsCount: activeNow,
        availableNow: Math.max(0, r.quantity - activeNow),
        canManage: actor.canManageAll,
      };
    });
}

/** Создание ресурса компании в мок-хранилище. */
export function createMockResource(
  state: MockResourcesState,
  actor: MockActor,
  body: CreateResourceBody,
): Resource {
  const type = state.types.find((t) => t.id === body.typeId && t.archivedAt === null);
  if (!type) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Тип ресурса не найден');
  const quantity = body.quantity ?? 1;
  if (quantity > 1 && !type.allowQuantityPool) {
    throw new MockResourceError(422, ErrorCode.RESOURCE_QUANTITY_NOT_ALLOWED, 'Пул запрещён');
  }
  const now = new Date().toISOString();
  const res: Resource = {
    id: crypto.randomUUID(),
    typeId: body.typeId,
    name: body.name.trim(),
    subtitle: body.subtitle ?? null,
    description: body.description ?? null,
    color: body.color ?? null,
    quantity,
    ownerUserId: body.ownerUserId ?? null,
    owner: body.ownerUserId
      ? { id: body.ownerUserId, displayName: actor.displayName, avatarUrl: null }
      : null,
    status: body.status ?? 'available',
    statusReason: body.statusReason ?? null,
    unavailableUntil: body.unavailableUntil ?? null,
    archivedAt: null,
    sortOrder: body.sortOrder ?? state.resources.length + 1,
    createdAt: now,
    updatedAt: now,
    activeBookingsCount: 0,
    availableNow: quantity,
    canManage: true,
  };
  state.resources.push(res);
  return res;
}

/** Редактирование ресурса в мок-хранилище. */
export function updateMockResource(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
  body: UpdateResourceBody,
): Resource {
  const res = state.resources.find((r) => r.id === id);
  if (!res) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Ресурс не найден');
  if (body.quantity !== undefined && body.quantity < res.quantity) {
    const busy = state.bookings.filter(
      (b) => b.resourceId === id && (b.status === 'pending' || b.status === 'confirmed'),
    ).length;
    if (busy > body.quantity) {
      throw new MockResourceError(409, ErrorCode.RESOURCE_CAPACITY_IN_USE, 'Занято больше слотов');
    }
  }
  Object.assign(res, body, { updatedAt: new Date().toISOString() });
  return listMockResources(state, actor, { includeArchived: true }).find((r) => r.id === id)!;
}

/** Архивация ресурса в мок-хранилище (с опциональной отменой будущих броней). */
export function archiveMockResource(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
  cancelFutureBookings = false,
): Resource {
  const res = state.resources.find((r) => r.id === id);
  if (!res) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Ресурс не найден');
  const nowMs = Date.now();
  const active = state.bookings.filter(
    (b) =>
      b.resourceId === id &&
      (b.status === 'pending' || b.status === 'confirmed') &&
      (b.endsAt === null || Date.parse(b.endsAt) > nowMs),
  );
  if (active.length > 0 && !cancelFutureBookings) {
    throw new MockResourceError(
      409,
      ErrorCode.RESOURCE_HAS_ACTIVE_BOOKINGS,
      'Есть активные брони',
      { activeCount: active.length },
    );
  }
  for (const b of active) {
    b.status = 'cancelled';
    if (b.linkedChildId) {
      const child = state.bookings.find((c) => c.id === b.linkedChildId);
      if (child) child.status = 'cancelled';
    }
  }
  res.status = 'archived';
  res.archivedAt = new Date().toISOString();
  return listMockResources(state, actor, { includeArchived: true }).find((r) => r.id === id)!;
}
