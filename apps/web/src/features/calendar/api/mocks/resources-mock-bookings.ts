import {
  ErrorCode,
  expandRecurrence,
  isFieldFormSlot,
  type CreateResourceBookingBody,
  type Resource,
  type ResourceBooking,
  type ResourceBookingConflict,
  type ResourceBookingSuggestedSlot,
} from '@nodus/contracts';

import {
  MockResourceError,
  intervalsOverlap,
  type MockActor,
  type MockResourcesState,
  type StoredBooking,
} from './resources-mock-seed.js';

/** Поиск свободного `slotIndex ∈ [0, quantity - 1]` на заданном интервале. */
export function findFreeSlot(
  state: MockResourcesState,
  resource: Resource,
  startsAt: string,
  endsAt: string | null,
  excludeBookingId?: string,
): number | null {
  const usedSlots = new Set(
    state.bookings
      .filter(
        (b) =>
          b.resourceId === resource.id &&
          b.id !== excludeBookingId &&
          (b.status === 'pending' || b.status === 'confirmed') &&
          intervalsOverlap(b.startsAt, b.endsAt, startsAt, endsAt),
      )
      .map((b) => b.slotIndex),
  );
  for (let slot = 0; slot < resource.quantity; slot += 1) {
    if (!usedSlots.has(slot)) return slot;
  }
  return null;
}

/** Маскировка бронирования с учётом `hideDetails` для зрителя. */
export function presentMockBooking(
  state: MockResourcesState,
  b: StoredBooking,
  actor: MockActor,
): ResourceBooking {
  const res = state.resources.find((r) => r.id === b.resourceId);
  const canSee =
    actor.canManageAll ||
    b.holderUserId === actor.id ||
    b.createdById === actor.id ||
    res?.ownerUserId === actor.id;
  const detailsHidden = b.hideDetails && !canSee;
  const isChild = b.linkedParentBookingId !== null;
  const isActive = b.status === 'pending' || b.status === 'confirmed';
  const started = Date.parse(b.startsAt) <= Date.now();
  return {
    ...b,
    title: detailsHidden ? null : b.title,
    comment: detailsHidden ? null : b.comment,
    customFields: detailsHidden ? {} : b.customFields,
    customFieldRefs: detailsHidden ? [] : b.customFieldRefs,
    detailsHidden,
    permissions: {
      canEdit: !isChild && isActive && canSee,
      canCancel: !isChild && isActive && canSee,
      canDecide:
        !isChild && b.status === 'pending' && (actor.canManageAll || res?.ownerUserId === actor.id),
      canReturn: !isChild && b.status === 'confirmed' && started && canSee,
    },
  };
}

/** Проверка доступности ресурса и связанного ресурса. */
export function checkMockAvailability(
  state: MockResourcesState,
  actor: MockActor,
  input: {
    selection: CreateResourceBookingBody['selection'];
    startsAt: string;
    endsAt: string | null;
    withLinked?: boolean;
    linkedResourceId?: string | null;
    excludeBookingId?: string;
  },
): {
  available: boolean;
  selectedResourceId: string | null;
  selectedLinkedResourceId: string | null;
  conflicts: ResourceBookingConflict[];
  suggestedSlots: ResourceBookingSuggestedSlot[];
} {
  const sel = input.selection;
  const candidates =
    sel.mode === 'resource'
      ? state.resources.filter((r) => r.id === sel.resourceId && r.status === 'available')
      : state.resources.filter((r) => r.typeId === sel.typeId && r.status === 'available');
  const conflicts: ResourceBookingConflict[] = [];
  const collect = (res: Resource) => {
    for (const item of state.bookings) {
      if (
        item.resourceId !== res.id ||
        item.id === input.excludeBookingId ||
        (item.status !== 'pending' && item.status !== 'confirmed') ||
        !intervalsOverlap(item.startsAt, item.endsAt, input.startsAt, input.endsAt)
      ) {
        continue;
      }
      const shown = presentMockBooking(state, item, actor);
      conflicts.push({
        bookingId: item.id,
        resourceId: res.id,
        resourceName: res.name,
        startsAt: item.startsAt,
        endsAt: item.endsAt,
        status: item.status,
        holderName: item.holder.displayName,
        title: shown.title,
        detailsHidden: shown.detailsHidden,
      });
    }
  };
  for (const candidate of candidates) {
    if (
      findFreeSlot(state, candidate, input.startsAt, input.endsAt, input.excludeBookingId) === null
    ) {
      collect(candidate);
      continue;
    }
    const type = state.types.find((t) => t.id === candidate.typeId);
    let linkedId: string | null = null;
    if (input.withLinked && type?.linkedResourceTypeId) {
      const linkedCandidates = input.linkedResourceId
        ? state.resources.filter((r) => r.id === input.linkedResourceId && r.status === 'available')
        : state.resources.filter(
            (r) => r.typeId === type.linkedResourceTypeId && r.status === 'available',
          );
      const freeLinked = linkedCandidates.find(
        (lr) => findFreeSlot(state, lr, input.startsAt, input.endsAt) !== null,
      );
      if (!freeLinked) {
        for (const lr of linkedCandidates) collect(lr);
        continue;
      }
      linkedId = freeLinked.id;
    }
    return {
      available: true,
      selectedResourceId: candidate.id,
      selectedLinkedResourceId: linkedId,
      conflicts: [],
      suggestedSlots: [],
    };
  }
  return {
    available: false,
    selectedResourceId: null,
    selectedLinkedResourceId: null,
    conflicts,
    suggestedSlots: [],
  };
}

/** Создание одиночного, парного или повторяющегося бронирования в мок-хранилище. */
export function createMockBooking(
  state: MockResourcesState,
  actor: MockActor,
  body: CreateResourceBookingBody,
) {
  const sel = body.selection;
  const targetTypeId =
    sel.mode === 'any_in_type'
      ? sel.typeId
      : state.resources.find((r) => r.id === sel.resourceId)?.typeId;
  const type = state.types.find((t) => t.id === targetTypeId);
  if (!type) throw new MockResourceError(404, ErrorCode.NOT_FOUND, 'Ресурс не найден');
  if (body.endsAt === null && !type.allowOpenEnded) {
    throw new MockResourceError(
      422,
      ErrorCode.RESOURCE_OPEN_ENDED_NOT_ALLOWED,
      'Бессрочная запрещена',
    );
  }
  for (const item of type.form.fields) {
    if (isFieldFormSlot(item) && item.state === 'required') {
      const val = body.customFields?.[item.fieldId];
      if (val === undefined || val === null || val === '') {
        throw new MockResourceError(
          422,
          ErrorCode.CUSTOM_FIELD_REQUIRED,
          'Заполните обязательное поле',
          {
            fieldId: item.fieldId,
          },
        );
      }
    }
  }
  const occurrences =
    body.recurrence && body.endsAt
      ? expandRecurrence({
          startsAt: body.startsAt,
          durationMinutes: Math.max(
            1,
            Math.round((Date.parse(body.endsAt) - Date.parse(body.startsAt)) / 60_000),
          ),
          rule: body.recurrence,
        }).occurrences
      : [{ startsAt: body.startsAt, endsAt: body.endsAt }];
  const seriesId = body.recurrence ? crypto.randomUUID() : null;
  const skippedDates: string[] = [];
  const created: StoredBooking[] = [];

  for (const occ of occurrences) {
    const check = checkMockAvailability(state, actor, {
      selection: sel,
      startsAt: occ.startsAt,
      endsAt: occ.endsAt,
      withLinked: body.withLinked,
      linkedResourceId: body.linkedResourceId,
    });
    if (!check.available || !check.selectedResourceId) {
      if (body.conflictPolicy === 'skip') {
        skippedDates.push(occ.startsAt);
        continue;
      }
      throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_CONFLICT, 'Время занято', {
        conflicts: check.conflicts,
        suggestedSlots: check.suggestedSlots,
      });
    }
    const res = state.resources.find((r) => r.id === check.selectedResourceId)!;
    const now = new Date().toISOString();
    const parentId = crypto.randomUUID();
    const status: 'pending' | 'confirmed' =
      type.requiresApproval && !actor.canManageAll ? 'pending' : 'confirmed';
    const holder = {
      id: body.holderUserId ?? actor.id,
      displayName: actor.displayName,
      avatarUrl: null,
    };
    const base = {
      seriesId,
      eventId: null,
      holderUserId: holder.id,
      holder,
      createdById: actor.id,
      title: body.title,
      comment: body.comment ?? null,
      startsAt: occ.startsAt,
      endsAt: occ.endsAt,
      status,
      hideDetails: body.hideDetails ?? false,
      decidedById: null,
      decidedAt: null,
      decisionReason: null,
      returnedAt: null,
      returnedById: null,
      recurrence: body.recurrence ?? null,
      createdAt: now,
      updatedAt: now,
    };
    let linkedChild: StoredBooking | null = null;
    if (check.selectedLinkedResourceId) {
      const lRes = state.resources.find((r) => r.id === check.selectedLinkedResourceId)!;
      linkedChild = {
        ...base,
        id: crypto.randomUUID(),
        resourceId: lRes.id,
        resourceName: lRes.name,
        resourceTypeId: lRes.typeId,
        resourceColor: lRes.color,
        linkedParentBookingId: parentId,
        linkedChildBooking: null,
        linkedParentBooking: {
          id: parentId,
          resourceId: res.id,
          resourceName: res.name,
          title: body.title,
          detailsHidden: false,
        },
        linkedChildId: null,
        slotIndex: findFreeSlot(state, lRes, occ.startsAt, occ.endsAt) ?? 0,
        customFields: {},
        customFieldRefs: [],
      };
    }
    const parent: StoredBooking = {
      ...base,
      id: parentId,
      resourceId: res.id,
      resourceName: res.name,
      resourceTypeId: res.typeId,
      resourceColor: res.color,
      linkedParentBookingId: null,
      linkedChildBooking: linkedChild
        ? {
            id: linkedChild.id,
            resourceId: linkedChild.resourceId,
            resourceName: linkedChild.resourceName,
            ownerUserId: null,
            status,
          }
        : null,
      linkedParentBooking: null,
      linkedChildId: linkedChild?.id ?? null,
      slotIndex: findFreeSlot(state, res, occ.startsAt, occ.endsAt) ?? 0,
      customFields: body.customFields ?? {},
      customFieldRefs: [],
    };
    state.bookings.push(parent);
    if (linkedChild) state.bookings.push(linkedChild);
    created.push(parent);
  }
  if (created.length === 0) {
    throw new MockResourceError(409, ErrorCode.RESOURCE_BOOKING_CONFLICT, 'Все даты серии заняты');
  }
  return {
    booking: presentMockBooking(state, created[0]!, actor),
    createdCount: created.length,
    skippedDates,
  };
}
