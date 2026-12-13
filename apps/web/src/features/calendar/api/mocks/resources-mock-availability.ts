import type {
  CreateResourceBookingBody,
  Resource,
  ResourceBookingConflict,
  ResourceBookingSuggestedSlot,
} from '@nodus/contracts';

import { findFreeSlot, presentMockBooking } from './resources-mock-bookings.js';
import {
  intervalsOverlap,
  type MockActor,
  type MockResourcesState,
} from './resources-mock-seed.js';

/** Проверка доступности ресурса и связанного ресурса в MSW-хранилище (#470). */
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
  const excludeIds = new Set<string>();
  if (input.excludeBookingId) {
    excludeIds.add(input.excludeBookingId);
    for (const item of state.bookings) {
      if (
        item.linkedParentBookingId === input.excludeBookingId &&
        (item.status === 'pending' || item.status === 'confirmed')
      ) {
        excludeIds.add(item.id);
      }
    }
  }
  const excludeList = [...excludeIds];
  const conflicts: ResourceBookingConflict[] = [];
  const collect = (res: Resource) => {
    for (const item of state.bookings) {
      if (
        item.resourceId !== res.id ||
        excludeIds.has(item.id) ||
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
    if (findFreeSlot(state, candidate, input.startsAt, input.endsAt, excludeList) === null) {
      collect(candidate);
      continue;
    }
    const type = state.types.find((t) => t.id === candidate.typeId);
    let linkedId: string | null = null;
    if (input.withLinked && type?.linkedResourceTypeId) {
      const linkedCandidates = input.linkedResourceId
        ? state.resources.filter(
            (r) =>
              r.id === input.linkedResourceId &&
              r.typeId === type.linkedResourceTypeId &&
              r.status === 'available',
          )
        : state.resources.filter(
            (r) => r.typeId === type.linkedResourceTypeId && r.status === 'available',
          );
      const freeLinked = linkedCandidates.find(
        (lr) => findFreeSlot(state, lr, input.startsAt, input.endsAt, excludeList) !== null,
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
