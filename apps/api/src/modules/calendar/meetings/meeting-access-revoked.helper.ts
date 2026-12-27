import type { CalendarEventWithRelations } from './meetings.repository.js';

/**
 * Вычисляет пользователей, потерявших доступ к встрече после её правки (#1918):
 * - исключённые из списка участников при обновлении одиночной встречи / всей серии;
 * - исключённые из одиночного вхождения, если их больше нет в мастере и других исключениях;
 * - все неучастники при сужении видимости (`isCompanyEvent: true → false` или `visibility → 'private'`).
 */
export function computeMeetingAccessRevoked(input: {
  event: CalendarEventWithRelations;
  single: boolean;
  split: boolean;
  stampDate: Date;
  oldAudience: ReadonlySet<string>;
  nextAttendeeIds: readonly string[];
  nextIsCompanyEvent: boolean;
  nextVisibility: 'default' | 'private';
}): { removedUserIds: string[]; retainUserIds?: string[] } | undefined {
  if (input.split) return undefined;
  const { event, single, stampDate, oldAudience, nextAttendeeIds, nextIsCompanyEvent } = input;
  const nextSet = new Set(nextAttendeeIds);
  const dropped = [...oldAudience].filter((uid) => uid !== event.organizerId && !nextSet.has(uid));

  let removedUserIds: string[] = [];
  if (!nextIsCompanyEvent && dropped.length > 0) {
    if (!single) {
      removedUserIds = dropped;
    } else {
      const masterSet = new Set(event.attendees.map((a) => a.userId));
      const otherExceptionUsers = new Set<string>();
      for (const ex of event.exceptions) {
        if (ex.isCancelled || ex.occurrenceStart.getTime() === stampDate.getTime()) continue;
        if (ex.overrideAttendeesSet) {
          for (const uid of ex.overrideAttendeeIds) otherExceptionUsers.add(uid);
        }
      }
      removedUserIds = dropped.filter(
        (uid) => !masterSet.has(uid) && !otherExceptionUsers.has(uid),
      );
    }
  }

  const narrowedScope =
    !single &&
    ((event.isCompanyEvent && !nextIsCompanyEvent) ||
      (event.visibility !== 'private' && input.nextVisibility === 'private'));
  const retainUserIds = narrowedScope ? [event.organizerId, ...nextAttendeeIds] : undefined;

  if (removedUserIds.length === 0 && retainUserIds === undefined) return undefined;
  return { removedUserIds, ...(retainUserIds ? { retainUserIds } : {}) };
}
