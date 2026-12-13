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
  if (b.linkedParentBookingId) {
    throw new MockResourceError(
      409,
      ErrorCode.RESOURCE_LINKED_BOOKING_MANAGED_BY_PARENT,
      'Управляется родителем',
    );
  }
  const nextStart = body.startsAt ?? b.startsAt;
  const nextEnd = body.endsAt !== undefined ? body.endsAt : b.endsAt;
  const res = state.resources.find((r) => r.id === (body.resourceId ?? b.resourceId))!;
  const slot = findFreeSlot(state, res, nextStart, nextEnd, b.id);
  if (slot === null) {
    throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_CONFLICT, 'Время занято');
  }
  Object.assign(b, {
    ...(body.title !== undefined ? { title: body.title } : {}),
    ...(body.comment !== undefined ? { comment: body.comment } : {}),
    ...(body.hideDetails !== undefined ? { hideDetails: body.hideDetails } : {}),
    startsAt: nextStart,
    endsAt: nextEnd,
    slotIndex: slot,
    updatedAt: new Date().toISOString(),
  });
  if (b.linkedChildId) {
    const child = state.bookings.find((c) => c.id === b.linkedChildId);
    if (child) {
      child.startsAt = nextStart;
      child.endsAt = nextEnd;
    }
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
  if (b.status !== 'confirmed' || Date.parse(b.startsAt) > Date.now()) {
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
