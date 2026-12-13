import { ErrorCode, type ResourceBooking, type UpdateResourceBookingBody } from '@nodus/contracts';

import { findFreeSlot, presentMockBooking } from './resources-mock-bookings.js';
import {
  MockResourceError,
  type MockActor,
  type MockResourcesState,
} from './resources-mock-seed.js';

/** Обновление бронирования в мок-хранилище. */
export function updateMockBooking(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
  body: UpdateResourceBookingBody,
): ResourceBooking {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Бронь не найдена');
  if (b.eventId)
    throw new MockResourceError(
      409,
      ErrorCode.RESOURCE_BOOKING_INVALID_STATE,
      'Измените время встречи',
    );
  if (b.linkedParentBookingId) {
    throw new MockResourceError(
      409,
      ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
      'Управляется родителем',
    );
  }
  const nextStart = body.startsAt ?? b.startsAt;
  const nextEnd = body.endsAt !== undefined ? body.endsAt : b.endsAt;
  const res = state.resources.find((r) => r.id === (body.resourceId ?? b.resourceId));
  if (!res) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Ресурс не найден');
  if (res.typeId !== b.resourceTypeId) {
    throw new MockResourceError(422, ErrorCode.VALIDATION_FAILED, 'Нельзя сменить тип ресурса');
  }
  const excludeIds = b.linkedChildId ? [b.id, b.linkedChildId] : [b.id];
  const slot = findFreeSlot(state, res, nextStart, nextEnd, excludeIds);
  if (slot === null) {
    throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_CONFLICT, 'Время занято');
  }
  const nextCustomFields = { ...b.customFields };
  if (body.customFields) {
    for (const [key, val] of Object.entries(body.customFields)) {
      if (val === null) delete nextCustomFields[key];
      else nextCustomFields[key] = val;
    }
  }
  const nowIso = new Date().toISOString();
  Object.assign(b, {
    resourceId: res.id,
    resourceName: res.name,
    resourceColor: res.color,
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.comment !== undefined ? { comment: body.comment } : {}),
    ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
    customFields: nextCustomFields,
    startsAt: nextStart,
    endsAt: nextEnd,
    slotIndex: slot,
    updatedAt: nowIso,
  });

  // Синхронизация связанной брони водителя при смене/снятии `withLinked` или `linkedResourceId`.
  const existingChild = b.linkedChildId
    ? state.bookings.find((c) => c.id === b.linkedChildId)
    : undefined;
  if (body.withLinked === false) {
    if (existingChild) existingChild.status = 'cancelled';
    b.linkedChildId = null;
    b.linkedChildBooking = null;
  } else if (body.withLinked === true || body.linkedResourceId !== undefined) {
    const type = state.types.find((t) => t.id === res.typeId);
    const linkedPool = body.linkedResourceId
      ? state.resources.filter((r) => r.id === body.linkedResourceId && r.status === 'available')
      : state.resources.filter(
          (r) => r.typeId === type?.linkedResourceTypeId && r.status === 'available',
        );
    const chosen = linkedPool.find(
      (lr) => findFreeSlot(state, lr, nextStart, nextEnd, excludeIds) !== null,
    );
    if (!chosen) {
      throw new MockResourceError(
        409,
        ErrorCode.RESOURCE_BOOKING_CONFLICT,
        'Связанный ресурс занят',
      );
    }
    const lSlot = findFreeSlot(state, chosen, nextStart, nextEnd, excludeIds) ?? 0;
    if (existingChild) {
      Object.assign(existingChild, {
        resourceId: chosen.id,
        resourceName: chosen.name,
        resourceColor: chosen.color,
        startsAt: nextStart,
        endsAt: nextEnd,
        slotIndex: lSlot,
        status: b.status,
      });
    } else {
      const childId = crypto.randomUUID();
      state.bookings.push({
        ...b,
        id: childId,
        resourceId: chosen.id,
        resourceName: chosen.name,
        resourceTypeId: chosen.typeId,
        resourceColor: chosen.color,
        linkedParentBookingId: b.id,
        linkedChildBooking: null,
        linkedChildId: null,
        linkedParentBooking: {
          id: b.id,
          resourceId: b.resourceId,
          resourceName: b.resourceName,
          title: b.title,
          detailsHidden: false,
        },
        slotIndex: lSlot,
        customFields: {},
        customFieldRefs: [],
      });
      b.linkedChildId = childId;
    }
    b.linkedChildBooking = {
      id: b.linkedChildId!,
      resourceId: chosen.id,
      resourceName: chosen.name,
      ownerUserId: chosen.ownerUserId,
      status: b.status,
    };
  } else if (
    existingChild &&
    (existingChild.status === 'pending' || existingChild.status === 'confirmed')
  ) {
    existingChild.startsAt = nextStart;
    existingChild.endsAt = nextEnd;
  }
  return presentMockBooking(state, b, actor);
}

/** Согласование или отклонение бронирования в мок-хранилище. */
export function decideMockBooking(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
  decision: 'approve' | 'reject',
  reason?: string | null,
): ResourceBooking {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Бронь не найдена');
  if (b.status !== 'pending') {
    throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_INVALID_STATE, 'Не в ожидании');
  }
  b.status = decision === 'approve' ? 'confirmed' : 'rejected';
  b.decidedById = actor.id;
  b.decidedAt = new Date().toISOString();
  b.decisionReason = reason ?? null;
  if (b.linkedChildId) {
    const child = state.bookings.find((c) => c.id === b.linkedChildId);
    if (child) child.status = b.status;
  }
  return presentMockBooking(state, b, actor);
}

/** Досрочный возврат ресурса («Вернуть») в мок-хранилище. */
export function returnMockBooking(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
): ResourceBooking {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Бронь не найдена');
  if (b.status !== 'confirmed' || b.endsAt !== null || Date.parse(b.startsAt) > Date.now()) {
    throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_INVALID_STATE, 'Нельзя вернуть');
  }
  const now = new Date();
  const minEnd = new Date(Date.parse(b.startsAt) + 60_000);
  b.status = 'returned';
  b.returnedAt = now.toISOString();
  b.returnedById = actor.id;
  b.endsAt = (now > minEnd ? now : minEnd).toISOString();
  if (b.linkedChildId) {
    const child = state.bookings.find((c) => c.id === b.linkedChildId);
    if (child) {
      child.status = 'returned';
      child.endsAt = b.endsAt;
    }
  }
  return presentMockBooking(state, b, actor);
}

/** Отмена одиночной брони или серии бронирований в мок-хранилище. */
export function cancelMockBooking(
  state: MockResourcesState,
  actor: MockActor,
  id: string,
  scope: 'this' | 'following' | 'all' = 'this',
): ResourceBooking {
  const b = state.bookings.find((x) => x.id === id);
  if (!b) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Бронь не найдена');
  if (b.linkedParentBookingId) {
    throw new MockResourceError(
      409,
      ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
      'Управляется родителем',
    );
  }
  const targets =
    scope !== 'this' && b.seriesId
      ? state.bookings.filter(
          (x) =>
            x.seriesId === b.seriesId &&
            x.linkedParentBookingId === null &&
            (scope === 'all' || Date.parse(x.startsAt) >= Date.parse(b.startsAt)),
        )
      : [b];
  for (const item of targets) {
    item.status = 'cancelled';
    if (item.linkedChildId) {
      const child = state.bookings.find((c) => c.id === item.linkedChildId);
      if (child) child.status = 'cancelled';
    }
  }
  return presentMockBooking(state, b, actor);
}
