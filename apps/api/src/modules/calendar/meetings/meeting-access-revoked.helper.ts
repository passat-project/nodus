import type { CalendarEventWithRelations } from './meetings.repository.js';

/** Событие потери доступа к конкретному `calendar_event` для очистки уведомлений (#1918). */
export interface MeetingAccessRevokedResult {
  eventId: string;
  removedUserIds: string[];
  retainUserIds?: string[];
}

/** Собирает пользователей из `overrideAttendeeIds` не-отменённых исключений, подходящих под фильтр. */
function exceptionAttendeeIds(
  event: CalendarEventWithRelations,
  predicate: (ex: CalendarEventWithRelations['exceptions'][number]) => boolean,
): Set<string> {
  const users = new Set<string>();
  for (const ex of event.exceptions) {
    if (ex.isCancelled || !ex.overrideAttendeesSet || !predicate(ex)) continue;
    for (const uid of ex.overrideAttendeeIds) users.add(uid);
  }
  return users;
}

/**
 * Вычисляет пользователей, потерявших доступ к встрече после её правки (#1918):
 * - исключённые из списка участников при обновлении одиночной встречи / всей серии
 *   (включая разовых участников удаляемых исключений при `timeOrRuleChanged`);
 * - исключённые из одиночного вхождения, если их больше нет в мастере и других исключениях;
 * - при `split` (`scope: 'following'`) — разовые участники исключений `>= stampDate`,
 *   отсутствующие в мастере и исключениях `< stampDate` (уведомления на исходном `event.id`);
 * - все неучастники при сужении видимости (`isCompanyEvent: true → false` или `visibility → 'private'`).
 */
export function computeMeetingAccessRevoked(input: {
  event: CalendarEventWithRelations;
  single: boolean;
  split: boolean;
  timeOrRuleChanged: boolean;
  stampDate: Date;
  oldAudience: ReadonlySet<string>;
  nextAttendeeIds: readonly string[];
  nextIsCompanyEvent: boolean;
  nextVisibility: 'default' | 'private';
}): MeetingAccessRevokedResult | undefined {
  const { event, single, split, timeOrRuleChanged, stampDate, oldAudience, nextAttendeeIds } =
    input;
  const masterSet = new Set(event.attendees.map((a) => a.userId));

  if (split) {
    // При разбиении серии (`scope: 'following'`) исключения `>= stampDate` переносятся/удаляются
    // из исходного `event.id`: пользователи, бывшие только в них, теряют доступ к исходному `event.id`.
    if (event.isCompanyEvent) return undefined;
    const stampMs = stampDate.getTime();
    const headExUsers = exceptionAttendeeIds(event, (ex) => ex.occurrenceStart.getTime() < stampMs);
    const tailExUsers = exceptionAttendeeIds(
      event,
      (ex) => ex.occurrenceStart.getTime() >= stampMs,
    );
    const removedUserIds = [...tailExUsers].filter(
      (uid) => uid !== event.organizerId && !masterSet.has(uid) && !headExUsers.has(uid),
    );
    return removedUserIds.length > 0 ? { eventId: event.id, removedUserIds } : undefined;
  }

  const nextSet = new Set(nextAttendeeIds);
  const previousAudience = new Set<string>(oldAudience);
  if (!single && timeOrRuleChanged) {
    // При смене времени/правила серии `applyMasterOrSingleUpdateTx` удаляет все исключения:
    // разовые участники прошлых исключений теряют доступ, если не добавлены в новый состав.
    for (const uid of exceptionAttendeeIds(event, () => true)) previousAudience.add(uid);
  }

  const dropped = [...previousAudience].filter(
    (uid) => uid !== event.organizerId && !nextSet.has(uid),
  );

  let removedUserIds: string[] = [];
  if (!input.nextIsCompanyEvent && dropped.length > 0) {
    if (!single) {
      removedUserIds = dropped;
    } else {
      const otherExceptionUsers = exceptionAttendeeIds(
        event,
        (ex) => ex.occurrenceStart.getTime() !== stampDate.getTime(),
      );
      removedUserIds = dropped.filter(
        (uid) => !masterSet.has(uid) && !otherExceptionUsers.has(uid),
      );
    }
  }

  const narrowedScope =
    !single &&
    ((event.isCompanyEvent && !input.nextIsCompanyEvent) ||
      (event.visibility !== 'private' && input.nextVisibility === 'private'));
  const retainUserIds = narrowedScope ? [event.organizerId, ...nextAttendeeIds] : undefined;

  if (removedUserIds.length === 0 && retainUserIds === undefined) return undefined;
  return {
    eventId: event.id,
    removedUserIds,
    ...(retainUserIds ? { retainUserIds } : {}),
  };
}
