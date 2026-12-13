import { Inject, Injectable } from '@nestjs/common';
import {
  MEETING_LIMITS,
  shiftCalendarDate,
  type AuthUser,
  type MeetingAvailability,
  type MeetingAvailabilityBody,
  type MeetingInterval,
} from '@nodus/contracts';

import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { ABSENCES_READER, type AbsencesReader } from '../../absences/ports/absences-reader.port.js';
import { ResourceBookingsRepository } from '../bookings/resource-bookings.repository.js';
import { hasCalendarManageAll } from '../calendar-access.service.js';
import { ResourceTypesRepository } from '../resource-types/resource-types.repository.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  expandEventInWindow,
  isoIntervalsOverlap,
  resolveTargetOccurrence,
} from './meeting-occurrence.helper.js';
import { MeetingsRepository } from './meetings.repository.js';

/** Часовой пояс компании для расчёта рабочих окон `08:00–20:00` (Минск, UTC+3). */
const MINSK_OFFSET_HOURS = 3;

/** Преобразует UTC ISO-метку в календарную дату `YYYY-MM-DD` в Минске (UTC+3). */
function toMinskDate(iso: string): string {
  const shifted = new Date(Date.parse(iso) + MINSK_OFFSET_HOURS * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

/** Преобразует дату `YYYY-MM-DD` и время `HH:MM` (Минск, UTC+3) в UTC ISO-строку. */
function minskToIso(date: string, time: string): string {
  const [hh, mm] = time.split(':').map(Number);
  const utcMs =
    Date.parse(`${date}T00:00:00.000Z`) +
    ((hh ?? 0) - MINSK_OFFSET_HOURS) * 3_600_000 +
    (mm ?? 0) * 60_000;
  return new Date(utcMs).toISOString();
}

/** Строит занятость и проверку свободности для пула кандидатов-ресурсов (1:1 с эталоном). */
function computeResourcePool(
  candidates: ReadonlyArray<{ id: string; status: string; quantity: number }>,
  busyBySlot: ReadonlyMap<string, MeetingInterval[]>,
  query: MeetingAvailabilityBody,
) {
  const slots = candidates
    .filter((r) => r.status === 'available')
    .flatMap((r) =>
      Array.from({ length: r.quantity }, (_, i) => ({
        id: r.id,
        blocks: busyBySlot.get(`${r.id}:${i}`) ?? [],
      })),
    );
  const free = (period: MeetingInterval) =>
    slots.find(
      (slot) =>
        !slot.blocks.some((b) =>
          isoIntervalsOverlap(period.startsAt, period.endsAt, b.startsAt, b.endsAt),
        ),
    );
  const edges = [
    ...new Set([
      query.from,
      query.to,
      ...slots.flatMap((s) =>
        s.blocks
          .flatMap((b) => [b.startsAt, b.endsAt])
          .filter(
            (at) =>
              Date.parse(at) > Date.parse(query.from) && Date.parse(at) < Date.parse(query.to),
          ),
      ),
    ]),
  ].sort((a, b) => Date.parse(a) - Date.parse(b));

  const blocks: MeetingInterval[] = [];
  for (let i = 1; i < edges.length; i += 1) {
    const period = { startsAt: edges[i - 1]!, endsAt: edges[i]! };
    if (!free(period)) blocks.push(period);
  }
  const selected = free({ startsAt: query.startsAt, endsAt: query.endsAt });
  return {
    free,
    row: { resourceId: selected?.id ?? null, busy: blocks, available: Boolean(selected) },
  };
}

/**
 * Сервис расчёта занятости участников, отсутствий и ресурсов (`POST /calendar/availability`, #471 Р4):
 * - возвращает обезличенные интервалы занятости (без названий чужих встреч);
 * - подтягивает только подтверждённые отсутствия через `ABSENCES_READER` с маскировкой причин;
 * - исключает редактируемое вхождение (`excludeEventId + excludeOccurrenceStart`);
 * - предлагает до 5 свободных окон `08:00–20:00` Пн–Пт с шагом 30 мин.
 */
@Injectable()
export class AvailabilityService {
  constructor(
    private readonly meetingsRepo: MeetingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    private readonly typesRepo: ResourceTypesRepository,
    private readonly bookingsRepo: ResourceBookingsRepository,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(ABSENCES_READER) private readonly absencesReader: AbsencesReader,
  ) {}

  /** Вычисляет полосы занятости и свободные окна для формы встречи и окна переноса. */
  async check(user: AuthUser, body: MeetingAvailabilityBody): Promise<MeetingAvailability> {
    const activeRequested =
      body.userIds.length > 0 ? await this.users.filterActiveUserIds(body.userIds) : [];
    const userIds = [...new Set([user.id, ...activeRequested])];

    const fromDate = new Date(body.from);
    const toDate = new Date(body.to);
    const firstDay = toMinskDate(body.from);
    const lastDay = toMinskDate(new Date(Date.parse(body.to) - 1).toISOString());

    const [events, absences, allResources, allTypes] = await Promise.all([
      this.meetingsRepo.findInWindow(fromDate, toDate, { userIds, includeCompany: false }),
      this.absencesReader.listWindowForUsers(userIds, firstDay, lastDay, user),
      body.resources.length > 0 ? this.resourcesRepo.findAll() : Promise.resolve([]),
      body.resources.length > 0
        ? this.typesRepo.findAll({ includeArchived: true })
        : Promise.resolve([]),
    ]);

    const excludeOccMs = body.excludeOccurrenceStart
      ? Date.parse(body.excludeOccurrenceStart)
      : null;
    // Авторизуем `excludeEventId`: исключаем только встречи, к которым у актёра есть доступ (защита от оракула).
    let canExcludeEvent = false;
    if (body.excludeEventId && excludeOccMs !== null) {
      const targetEv =
        events.find((e) => e.id === body.excludeEventId) ??
        (await this.meetingsRepo.findById?.(body.excludeEventId)) ??
        null;
      if (targetEv) {
        const targetOcc = resolveTargetOccurrence(targetEv, body.excludeOccurrenceStart);
        if (targetOcc) {
          const isParticipant = targetOcc.attendees.some((a) => a.userId === user.id);
          canExcludeEvent =
            isParticipant ||
            targetOcc.isCompanyEvent ||
            (hasCalendarManageAll(user) && targetOcc.visibility !== 'private');
        }
      }
    }

    const expanded = events.flatMap((e) =>
      expandEventInWindow(e, { from: body.from, to: body.to }),
    );
    const isExcluded = (eventId: string, occurrenceStart: string): boolean =>
      Boolean(
        canExcludeEvent &&
        body.excludeEventId &&
        excludeOccMs !== null &&
        eventId === body.excludeEventId &&
        Date.parse(occurrenceStart) === excludeOccMs,
      );

    const usersResult = userIds.map((uid) => ({
      userId: uid,
      busy: expanded
        .filter(
          (occ) =>
            !isExcluded(occ.event.id, occ.occurrenceStart) &&
            occ.attendees.some((a) => a.userId === uid && a.status !== 'declined'),
        )
        .map((occ) => ({ startsAt: occ.startsAt, endsAt: occ.endsAt })),
      absences: absences
        .filter((a) => a.userId === uid)
        .map((a) => {
          const hourly = Boolean(a.startDate === a.endDate && a.startTime && a.endTime);
          return {
            type: a.type,
            endDate: a.endDate,
            startsAt: minskToIso(a.startDate, hourly ? a.startTime! : '00:00'),
            endsAt: hourly
              ? minskToIso(a.startDate, a.endTime!)
              : a.endDate
                ? minskToIso(shiftCalendarDate(a.endDate, 1), '00:00')
                : body.to,
          };
        }),
    }));

    // Занятость ресурсов (включая кандидатов связанных типов) с исключением броней текущего вхождения.
    const resourceById = new Map(allResources.map((r) => [r.id, r]));
    const typeById = new Map(allTypes.map((t) => [t.id, t]));
    const neededResourceIds = new Set<string>();
    for (const sel of body.resources) {
      neededResourceIds.add(sel.resourceId);
      const main = resourceById.get(sel.resourceId);
      const mainType = main ? typeById.get(main.typeId) : undefined;
      if (sel.withLinked && mainType?.linkedResourceTypeId) {
        for (const r of allResources) {
          if (
            r.typeId === mainType.linkedResourceTypeId &&
            (!sel.linkedResourceId || r.id === sel.linkedResourceId)
          ) {
            neededResourceIds.add(r.id);
          }
        }
      }
    }

    const excludedBookingIds = new Set<string>();
    if (canExcludeEvent && body.excludeEventId && excludeOccMs !== null) {
      const eventBookings = await this.meetingsRepo.findBookingsForWindow(
        [body.excludeEventId],
        [new Date(excludeOccMs)],
      );
      for (const b of eventBookings) {
        const occMs = (b.eventOccurrenceStart ?? b.startsAt).getTime();
        if (occMs === excludeOccMs) {
          excludedBookingIds.add(b.id);
          for (const child of b.linkedChildBookings) excludedBookingIds.add(child.id);
        }
      }
    }

    const busyBookingRows =
      neededResourceIds.size > 0
        ? await this.bookingsRepo.findBusyInRange([...neededResourceIds], fromDate, toDate, [
            ...excludedBookingIds,
          ])
        : [];
    const busyBySlot = new Map<string, MeetingInterval[]>();
    for (const b of busyBookingRows) {
      const key = `${b.resourceId}:${b.slotIndex}`;
      const list = busyBySlot.get(key) ?? [];
      list.push({ startsAt: b.startsAt.toISOString(), endsAt: (b.endsAt ?? toDate).toISOString() });
      busyBySlot.set(key, list);
    }

    const poolChecks: ReturnType<typeof computeResourcePool>[] = [];
    const resourcesResult = body.resources.map(({ resourceId, withLinked, linkedResourceId }) => {
      const main = resourceById.get(resourceId);
      const mainType = main ? typeById.get(main.typeId) : undefined;
      const primary = computeResourcePool(main ? [main] : [], busyBySlot, body);
      poolChecks.push(primary);
      const linked = withLinked
        ? computeResourcePool(
            allResources.filter(
              (r) =>
                r.typeId === mainType?.linkedResourceTypeId &&
                (!linkedResourceId || r.id === linkedResourceId),
            ),
            busyBySlot,
            body,
          )
        : null;
      if (linked) poolChecks.push(linked);
      return {
        resourceId,
        busy: primary.row.busy,
        available: primary.row.available,
        linked: linked?.row ?? null,
      };
    });

    // Подбираем до 5 свободных окон той же длительности: Пн–Пт, 08:00–20:00 (Минск), шаг 30 мин.
    const blockedIntervals = usersResult.flatMap((u) => [...u.busy, ...u.absences]);
    const suggestedSlots: MeetingInterval[] = [];
    const durationMs = Date.parse(body.endsAt) - Date.parse(body.startsAt);
    const minStartMs = Math.max(Date.parse(body.from), Date.now());
    const currentStartMs = Date.parse(body.startsAt);
    const windowToMs = Date.parse(body.to);

    for (
      let day = firstDay;
      day <= lastDay && suggestedSlots.length < MEETING_LIMITS.suggestions;
      day = shiftCalendarDate(day, 1)
    ) {
      const wd = new Date(`${day}T00:00:00.000Z`).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      const dayEndMs = Math.min(Date.parse(minskToIso(day, '20:00')), windowToMs);
      for (
        let t = Date.parse(minskToIso(day, '08:00'));
        t + durationMs <= dayEndMs;
        t += 30 * 60_000
      ) {
        if (t < minStartMs || t === currentStartMs) continue;
        const slot = {
          startsAt: new Date(t).toISOString(),
          endsAt: new Date(t + durationMs).toISOString(),
        };
        const busyUser = blockedIntervals.some((b) =>
          isoIntervalsOverlap(slot.startsAt, slot.endsAt, b.startsAt, b.endsAt),
        );
        if (busyUser || poolChecks.some((check) => !check.free(slot))) continue;
        suggestedSlots.push(slot);
        if (suggestedSlots.length >= MEETING_LIMITS.suggestions) break;
      }
    }

    return { users: usersResult, resources: resourcesResult, suggestedSlots };
  }
}
