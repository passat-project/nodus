import type { ResourceAccessActor, ResourceTypeViewerAccess } from '@nodus/contracts';

import type { CalendarAccessService } from '../calendar-access.service.js';
import type { LockedResourceRow } from '../resources/resources.repository.js';
import { BookingSlotConflictSignal } from './booking-conflict.helpers.js';
import { resolveInitialBookingStatus } from './booking-events.helper.js';
import {
  pickFreeResourcePair,
  recordBusySlot,
  usedSlotsForInterval,
  type BusyInterval,
  type PlannedBookingOccurrence,
} from './booking-slot-picker.helper.js';

/** Раскладывает все вхождения новой брони/серии по свободным слотам с учётом `conflictPolicy`. */
export function planCreateOccurrences(input: {
  occurrences: ReadonlyArray<{ startsAt: string; endsAt: string | null }>;
  primaryIds: string[];
  linkedIds: string[];
  needLinked: boolean;
  lockIds: string[];
  conflictPolicy: 'fail' | 'skip';
  lockedMap: ReadonlyMap<string, LockedResourceRow>;
  busyByRes: Map<string, BusyInterval[]>;
  access: CalendarAccessService;
  actor: ResourceAccessActor;
  viewer: ResourceTypeViewerAccess;
  linkedViewer: ResourceTypeViewerAccess | null;
  typeRequiresApproval: boolean;
  linkedRequiresApproval: boolean;
  onAttempt: (occStart: Date, occEnd: Date | null) => void;
}): { planned: PlannedBookingOccurrence[]; skippedDates: string[] } {
  const planned: PlannedBookingOccurrence[] = [];
  const skippedDates: string[] = [];
  for (const occ of input.occurrences) {
    const occStart = new Date(occ.startsAt);
    const occEnd = occ.endsAt ? new Date(occ.endsAt) : null;
    input.onAttempt(occStart, occEnd);
    const usedByRes = usedSlotsForInterval(input.busyByRes, input.lockIds, occStart, occEnd);
    const { primary: chosenPrimary, linked: chosenLinked } = pickFreeResourcePair({
      primaryIds: input.primaryIds,
      linkedIds: input.linkedIds,
      needLinked: input.needLinked,
      lockedMap: input.lockedMap,
      usedByRes,
    });
    if (!chosenPrimary || (input.needLinked && !chosenLinked)) {
      if (input.conflictPolicy === 'skip') {
        skippedDates.push(occ.startsAt);
        continue;
      }
      throw new BookingSlotConflictSignal(
        occStart,
        occEnd,
        input.primaryIds,
        input.needLinked ? input.linkedIds : [],
      );
    }
    const status = resolveInitialBookingStatus({
      access: input.access,
      actor: input.actor,
      viewer: input.viewer,
      linkedViewer: input.linkedViewer,
      typeRequiresApproval: input.typeRequiresApproval,
      linkedRequiresApproval: input.linkedRequiresApproval,
      primaryOwnerId: chosenPrimary.ownerUserId,
      linkedOwnerId: chosenLinked?.ownerUserId ?? null,
    });
    recordBusySlot(input.busyByRes, chosenPrimary.id, occStart, occEnd, chosenPrimary.slot);
    if (chosenLinked) {
      recordBusySlot(input.busyByRes, chosenLinked.id, occStart, occEnd, chosenLinked.slot);
    }
    planned.push({ occStart, occEnd, primary: chosenPrimary, linked: chosenLinked, status });
  }
  return { planned, skippedDates };
}
