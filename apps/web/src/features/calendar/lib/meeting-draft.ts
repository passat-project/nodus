import {
  MEETING_LIMITS,
  isFieldFormSlot,
  shiftCalendarDate,
  ui,
  type CreateMeetingBody,
  type Meeting,
  type MeetingAvailabilityBody,
  type MeetingInterval,
  type RecurrenceRule,
  type Resource,
  type ResourceBooking,
  type ResourceType,
  type UserRef,
} from '@nodus/contracts';

import { localIsoDay } from '../../../shared/lib/local-day.js';
import { minutesToTime } from '../../../shared/ui/timeline/timeline-hours.js';
import { isoToMinskParts, minskDateTimeToIso } from './booking-timeline.js';

export type PatchMeeting = (patch: Partial<CreateMeetingBody>) => void;

export function meetingDraft(
  interval: MeetingInterval,
  meeting?: Meeting,
  guest?: UserRef | null,
): CreateMeetingBody {
  return {
    startsAt: interval.startsAt,
    endsAt: interval.endsAt,
    title: meeting?.title ?? '',
    allDay: meeting?.allDay ?? false,
    description: meeting?.description ?? null,
    visibility: meeting?.visibility ?? 'default',
    isCompanyEvent: meeting?.isCompanyEvent ?? false,
    reminderMinutes: meeting?.reminderMinutes ?? [15],
    recurrence: meeting?.recurrence ?? null,
    attendeeIds: meeting
      ? meeting.attendees.filter((a) => a.user.id !== meeting.organizer.id).map((a) => a.user.id)
      : guest
        ? [guest.id]
        : [],
    resources:
      meeting?.resources
        .filter(
          (r) => r.status !== 'rejected' && r.status !== 'cancelled' && r.status !== 'skipped',
        )
        .map(({ resourceId, withLinked, linkedResourceId, customFields }) => ({
          resourceId,
          withLinked,
          linkedResourceId,
          customFields,
        })) ?? [],
  };
}

/** Правило повтора не тронуто — иначе правку нельзя применить к одной встрече серии. */
export function sameRecurrence(a: RecurrenceRule | null, b: RecurrenceRule | null) {
  const key = (rule: RecurrenceRule | null) =>
    rule &&
    [rule.frequency, rule.interval, rule.until ?? '', rule.count ?? '', rule.byWeekday ?? ''].join(
      '|',
    );
  return key(a) === key(b);
}

/** DateTimePicker работает с настенными часами устройства. Сетка всегда живёт по Минску. */
export function pickerDate(iso: string) {
  const { date, time } = isoToMinskParts(iso);
  return new Date(`${date}T${time}:00`);
}

export function pickerIso(date: Date) {
  return minskDateTimeToIso(
    localIsoDay(date)!,
    minutesToTime(date.getHours() * 60 + date.getMinutes()),
  );
}

export function moveStart(draft: MeetingInterval, startsAt: string) {
  const duration = Date.parse(draft.endsAt) - Date.parse(draft.startsAt);
  return {
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + (duration > 0 ? duration : 3_600_000)).toISOString(),
  };
}

export function allDayRange(interval: MeetingInterval): MeetingInterval {
  const from = isoToMinskParts(interval.startsAt).date;
  const to = isoToMinskParts(new Date(Date.parse(interval.endsAt) - 1).toISOString()).date;
  return {
    startsAt: minskDateTimeToIso(from, '00:00'),
    endsAt: minskDateTimeToIso(shiftCalendarDate(to, 1), '00:00'),
  };
}

/** Формирует запрос проверки занятости; для многодневных округляет `to` до полуночи конца дня. */
export function availabilityRequest(
  draft: CreateMeetingBody,
  meeting?: Meeting,
): MeetingAvailabilityBody | null {
  const { startsAt, endsAt } = draft;
  const startMs = Date.parse(startsAt);
  const endMs = Date.parse(endsAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  const first = isoToMinskParts(startsAt).date;
  const from = minskDateTimeToIso(first, '00:00');
  const maxTo = minskDateTimeToIso(
    shiftCalendarDate(first, MEETING_LIMITS.availabilityDays),
    '00:00',
  );
  if (endMs > Date.parse(maxTo)) return null;
  const lastDay = isoToMinskParts(new Date(endMs - 1).toISOString()).date;
  const endOfLastDay = minskDateTimeToIso(shiftCalendarDate(lastDay, 1), '00:00');
  const minWindowTo = minskDateTimeToIso(shiftCalendarDate(first, 7), '00:00');
  const toMs = Math.min(
    Date.parse(maxTo),
    Math.max(Date.parse(endOfLastDay), Date.parse(minWindowTo)),
  );
  // При правке чужой встречи администратором включаем организатора в `userIds`, чтобы его занятость отображалась.
  const userIds = meeting
    ? [...new Set([meeting.organizer.id, ...draft.attendeeIds])].slice(0, MEETING_LIMITS.guests)
    : draft.attendeeIds;
  return {
    from,
    to: new Date(toMs).toISOString(),
    startsAt,
    endsAt,
    userIds,
    resources: draft.resources.map(({ resourceId, withLinked, linkedResourceId }) => ({
      resourceId,
      withLinked,
      linkedResourceId,
    })),
    ...(meeting
      ? { excludeEventId: meeting.id, excludeOccurrenceStart: meeting.occurrenceStart }
      : {}),
  };
}

export function bookingAllowed(resource: Resource, types: ResourceType[]) {
  const type = types.find((t) => t.id === resource.typeId);
  if (
    !type?.viewer.canBook ||
    type.archivedAt ||
    resource.status !== 'available' ||
    resource.archivedAt
  )
    return false;
  return (
    !type.linkedResourceTypeId ||
    type.linkedResourceOptional ||
    types.some((t) => t.id === type.linkedResourceTypeId && t.viewer.canBook && !t.archivedAt)
  );
}

/** Несколько последовательных броней одной единицы пула занимают один слот, не весь пул. */
export function busySlots(bookings: ResourceBooking[], exclude: Set<string>) {
  const result = new Map<string, Set<number>>();
  for (const booking of bookings) {
    if (exclude.has(booking.id) || (booking.status !== 'confirmed' && booking.status !== 'pending'))
      continue;
    const slots = result.get(booking.resourceId) ?? new Set<number>();
    slots.add(booking.slotIndex);
    result.set(booking.resourceId, slots);
  }
  return result;
}

/** Определяет причину блокировки по ресурсам: недоступный ресурс или незаполненное обязательное поле. */
export function resourceFormIssue(
  body: CreateMeetingBody,
  resources: Resource[],
  types: ResourceType[],
): 'unavailable' | 'missing_fields' | null {
  let hasMissingFields = false;
  for (const input of body.resources) {
    const resource = resources.find((r) => r.id === input.resourceId);
    if (!resource || !bookingAllowed(resource, types)) return 'unavailable';
    const type = types.find((t) => t.id === resource.typeId);
    const missing = type?.form.fields.some((slot) => {
      if (!isFieldFormSlot(slot) || slot.state !== 'required') return false;
      const value = input.customFields[slot.fieldId];
      return (
        value == null ||
        (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length)
      );
    });
    if (missing) hasMissingFields = true;
  }
  return hasMissingFields ? 'missing_fields' : null;
}

/** Проверяет, есть ли среди ресурсов недоступные или с незаполненными обязательными полями. */
export function missingResourceField(
  body: CreateMeetingBody,
  resources: Resource[],
  types: ResourceType[],
) {
  return resourceFormIssue(body, resources, types) !== null;
}

export function reminderText(minutes: number) {
  const t = ui.calendar.meetings;
  if (minutes === 0) return t.atStart;
  if (minutes === 1440) return t.dayBefore;
  return minutes % 60 === 0 ? t.hoursBefore(minutes / 60) : t.minutesBefore(minutes);
}
