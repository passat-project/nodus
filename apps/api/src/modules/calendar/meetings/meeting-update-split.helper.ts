import type { CreateMeetingBody } from '@nodus/contracts';

import type { ResolvedOccurrence } from './meeting-occurrence.helper.js';
import type { CalendarEventWithRelations } from './meetings.repository.js';
import { sameMeetingResources, splitSkippedResources } from './meeting-update.helpers.js';

/** Делит ресурсы одиночного вхождения: при неизменном составе/time сохраняет ранее пропущенные. */
export function splitSingleSkippedResources(
  resources: CreateMeetingBody['resources'],
  current: Pick<ResolvedOccurrence, 'resources' | 'skippedResourceIds'>,
  resourcesDefined: boolean,
  timeOrRuleChanged: boolean,
): { toReserve: CreateMeetingBody['resources']; preservedSkippedIds: string[] } {
  const keep =
    !timeOrRuleChanged && (!resourcesDefined || sameMeetingResources(resources, current.resources));
  return splitSkippedResources(resources, keep ? current.skippedResourceIds : new Set<string>());
}

/** Исключение точки разбиения с ранее пропущенными ресурсами для переноса в хвост серии. */
export function carriedSkippedExceptionForTail(
  event: CalendarEventWithRelations,
  stampDate: Date,
  tailEventId: string,
): CalendarEventWithRelations['exceptions'][number] | null {
  const stampException = event.exceptions.find(
    (ex) => ex.occurrenceStart.getTime() === stampDate.getTime(),
  );
  if (!stampException || stampException.skippedResourceIds.length === 0) return null;
  return {
    ...stampException,
    eventId: tailEventId,
    occurrenceStart: stampDate,
    isCancelled: false,
    overrideStartsAt: null,
    overrideEndsAt: null,
    overrideTitle: null,
    overrideVisibility: null,
    overrideResourcesJson: null,
    detachedResourceIds: [],
    skippedResourceIds: [...stampException.skippedResourceIds],
  };
}

/** Добавляет ранее пропущенные ресурсы точки разбиения в карту пропусков хвоста. */
export function mergeCarriedSkippedResources(
  skippedByOccurrence: Map<string, string[]>,
  stamp: string,
  carried: { skippedResourceIds: readonly string[] } | null,
): void {
  if (!carried) return;
  const prev = skippedByOccurrence.get(stamp) ?? [];
  skippedByOccurrence.set(stamp, [...new Set([...prev, ...carried.skippedResourceIds])]);
}
