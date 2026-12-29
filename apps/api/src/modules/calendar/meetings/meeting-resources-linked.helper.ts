import {
  CALENDAR_EVENTS,
  ErrorCode,
  ui,
  type AuthUser,
  type MeetingInterval,
  type MeetingResourceInput,
  type ResourceAccessActor,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { EventBus } from '../../../core/events/event-bus.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { BookingAvailabilityService } from '../bookings/booking-availability.service.js';
import { assertRequiredFormSlots } from '../bookings/booking-conflict.helpers.js';
import { parseResourceTypeForm, type CalendarAccessService } from '../calendar-access.service.js';
import { parseMeetingResources } from './meeting-occurrence.helper.js';
import type { CalendarEventWithRelations, MeetingsRepository } from './meetings.repository.js';

/** Вхождение встречи для резервирования ресурсов с опциональными per-occurrence переопределениями. */
export interface MeetingBookingOccurrenceInput {
  occurrenceStart: string;
  period: MeetingInterval;
  title?: string;
  visibility?: 'default' | 'private';
  resources?: readonly MeetingResourceInput[];
}

/** Результат бронирования одного ресурса встречи на набор вхождений. */
export interface MeetingResourceReserveResult {
  /** Карта `occurrenceStartIso -> skippedResourceIds[]` (заполняется при `conflictPolicy: 'skip'`). */
  skippedByOccurrence: Map<string, string[]>;
}

/**
 * Накладывает сохранённые исключения серии на список вхождений для бронирования ресурсов:
 * отбрасывает отменённые дни (`isCancelled`), подставляет перенесённые интервалы,
 * сохраняет `overrideVisibility` (не раскрывая приватные дни), `overrideTitle`,
 * `overrideResourcesJson` и исключает ранее отцепленные `detachedResourceIds`.
 */
export function applyExceptionsToBookingOccurrences(
  occurrences: ReadonlyArray<{ occurrenceStart: string; period: MeetingInterval }>,
  exceptions: CalendarEventWithRelations['exceptions'],
  defaults?: {
    title: string;
    visibility: 'default' | 'private';
    resources: readonly MeetingResourceInput[];
  },
): MeetingBookingOccurrenceInput[] {
  if (exceptions.length === 0) return [...occurrences];
  const byIso = new Map(exceptions.map((ex) => [ex.occurrenceStart.toISOString(), ex]));
  const result: MeetingBookingOccurrenceInput[] = [];
  for (const occ of occurrences) {
    const ex = byIso.get(occ.occurrenceStart);
    if (ex?.isCancelled) continue;
    const period =
      ex?.overrideStartsAt && ex?.overrideEndsAt
        ? {
            startsAt: ex.overrideStartsAt.toISOString(),
            endsAt: ex.overrideEndsAt.toISOString(),
          }
        : occ.period;
    const visibility = (ex?.overrideVisibility ?? defaults?.visibility) as
      'default' | 'private' | undefined;
    const title = ex?.overrideTitle ?? defaults?.title;
    const skipped = new Set(ex?.skippedResourceIds ?? []);
    let resources: readonly MeetingResourceInput[] | undefined;
    if (
      ex &&
      (ex.overrideResourcesJson !== null || ex.detachedResourceIds.length > 0 || skipped.size > 0)
    ) {
      const baseRes =
        ex.overrideResourcesJson !== null
          ? parseMeetingResources(ex.overrideResourcesJson)
          : (defaults?.resources ?? []);
      const excluded = new Set([...ex.detachedResourceIds, ...skipped]);
      resources = excluded.size > 0 ? baseRes.filter((r) => !excluded.has(r.resourceId)) : baseRes;
    }
    result.push({
      occurrenceStart: occ.occurrenceStart,
      period,
      ...(title !== undefined ? { title } : {}),
      ...(visibility !== undefined ? { visibility } : {}),
      ...(resources !== undefined ? { resources } : {}),
    });
  }
  return result;
}

/** Детерминированный ключ уникального ресурса встречи для кэширования его валидации. */
export function meetingResourceInputKey(item: MeetingResourceInput): string {
  return JSON.stringify([
    item.resourceId,
    Boolean(item.withLinked),
    item.linkedResourceId ?? null,
    item.customFields ?? {},
  ]);
}

/** Пакетно валидирует уникальные ресурсы встречи, их права, связанные пулы и форму кастомных полей. */
export async function prepareMeetingResourceInputsTx(
  deps: {
    availability: BookingAvailabilityService;
    access: CalendarAccessService;
    cfRegistry: CustomFieldRegistry;
  },
  tx: TransactionClient,
  input: {
    user: AuthUser;
    actor: ResourceAccessActor;
    uniqueInputs: ReadonlyMap<string, MeetingResourceInput>;
  },
) {
  const preparedByKey = new Map<
    string,
    {
      item: MeetingResourceInput;
      resolved: Awaited<ReturnType<BookingAvailabilityService['resolveCandidates']>>;
      viewer: ReturnType<CalendarAccessService['viewerFor']>;
      linkedViewer: ReturnType<CalendarAccessService['viewerFor']> | null;
      needLinked: boolean;
      preparedFields: Record<string, unknown>;
    }
  >();
  const allCandidateIds = new Set<string>();
  for (const [key, item] of input.uniqueInputs) {
    const resolved = await deps.availability.resolveCandidates(
      { mode: 'resource', resourceId: item.resourceId },
      item.withLinked,
      item.linkedResourceId,
      tx,
    );
    const viewer = deps.access.viewerFor(resolved.type.accessJson, input.actor);
    const needLinked = Boolean(item.withLinked && resolved.type.linkedResourceTypeId);
    const linkedViewer = resolved.linkedType
      ? deps.access.viewerFor(resolved.linkedType.accessJson, input.actor)
      : null;
    if (
      !viewer.canBook ||
      resolved.primaryIds.length === 0 ||
      (needLinked && (!linkedViewer?.canBook || resolved.linkedIds.length === 0)) ||
      (!needLinked && resolved.type.linkedResourceTypeId && !resolved.type.linkedResourceOptional)
    ) {
      throw new DomainException(
        ErrorCode.RESOURCE_UNAVAILABLE,
        ui.calendar.meetings.resourceUnavailable,
      );
    }
    const preparedFields = await deps.cfRegistry.prepareCreate(
      {
        target: { kind: 'resource_type', id: resolved.type.id },
        input: item.customFields ?? {},
        authorId: input.user.id,
        actor: input.user,
      },
      tx,
    );
    assertRequiredFormSlots(parseResourceTypeForm(resolved.type.formJson), preparedFields);
    for (const id of [...resolved.primaryIds, ...resolved.linkedIds]) allCandidateIds.add(id);
    preparedByKey.set(key, {
      item,
      resolved,
      viewer,
      linkedViewer,
      needLinked,
      preparedFields,
    });
  }
  return { preparedByKey, allCandidateIds };
}

/**
 * Убирает архивированный опциональный связанный ресурс (`linkedResourceId`) из JSON-описаний
 * ресурсов встречи и её исключений, затем эмитит `calendar.event_changed` для синхронизации UI.
 */
export async function detachLinkedResourceFromMeetingsTx(
  meetingsRepo: MeetingsRepository,
  events: EventBus,
  tx: TransactionClient,
  input: {
    archivedLinkedResourceId: string;
    bookings: ReadonlyArray<{
      eventId: string | null;
      resourceId: string;
      eventOccurrenceStart?: Date | null;
      startsAt: Date;
    }>;
    actorId: string;
    eventsAlreadyLocked?: boolean;
  },
): Promise<void> {
  const byEvent = new Map<string, Set<string>>();
  for (const b of input.bookings) {
    if (!b.eventId) continue;
    const set = byEvent.get(b.eventId) ?? new Set<string>();
    set.add(b.resourceId);
    byEvent.set(b.eventId, set);
  }
  if (byEvent.size === 0) return;

  const sortedEventIds = [...byEvent.keys()].sort();
  if (!input.eventsAlreadyLocked) {
    await meetingsRepo.lockEventsForUpdate(sortedEventIds, tx);
  }

  const stripLinked = (
    raw: unknown,
    primaryIds: ReadonlySet<string>,
  ): { changed: boolean; next: MeetingResourceInput[] } => {
    const list = parseMeetingResources(raw);
    let changed = false;
    const next = list.map((item) => {
      if (!primaryIds.has(item.resourceId)) return item;
      if (!item.withLinked && item.linkedResourceId !== input.archivedLinkedResourceId) return item;
      if (item.linkedResourceId && item.linkedResourceId !== input.archivedLinkedResourceId) {
        return item;
      }
      changed = true;
      return { ...item, withLinked: false, linkedResourceId: null };
    });
    return { changed, next };
  };

  for (const eventId of sortedEventIds) {
    const primaryIds = byEvent.get(eventId)!;
    const event = await meetingsRepo.findById(eventId, tx);
    if (!event || event.cancelledAt) continue;

    const masterStrip = stripLinked(event.resourcesJson, primaryIds);
    if (masterStrip.changed) {
      await meetingsRepo.updateEvent(
        event.id,
        { resourcesJson: masterStrip.next as unknown as Prisma.InputJsonValue },
        tx,
      );
    }
    for (const ex of event.exceptions) {
      if (ex.overrideResourcesJson === null) continue;
      const exStrip = stripLinked(ex.overrideResourcesJson, primaryIds);
      if (exStrip.changed) {
        await meetingsRepo.upsertException(
          event.id,
          ex.occurrenceStart,
          {
            id: ex.id,
            eventId: event.id,
            occurrenceStart: ex.occurrenceStart,
            overrideResourcesJson: exStrip.next as unknown as Prisma.InputJsonValue,
          },
          { overrideResourcesJson: exStrip.next as unknown as Prisma.InputJsonValue },
          tx,
        );
      }
    }

    const audience = [...new Set([event.organizerId, ...event.attendees.map((a) => a.userId)])];
    await events.emit(
      tx,
      CALENDAR_EVENTS.EVENT_CHANGED,
      {
        eventId: event.id,
        change: 'resources',
        isCompanyEvent: event.isCompanyEvent,
        audience,
      },
      { actorId: input.actorId, aggregateType: 'calendar_event', aggregateId: event.id },
    );
  }
}
