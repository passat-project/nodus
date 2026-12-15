import {
  extractActorTokens,
  type AuthUser,
  type FilterGroup,
  type ListEntity,
  type MeetingResource,
  type MeetingSummary,
  type ResourceBooking,
} from '@nodus/contracts';

import { evalFilterTree, type FilterEvalSpec } from '../../core/lists/filter-tree-eval.js';
import {
  EMPTY_RESOLVED_ACTORS,
  type FilterActorResolver,
  type ResolvedActorResult,
} from '../../core/ports/filter-actor-resolver.port.js';
import type { SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import type { ResolvedOccurrence } from './meetings/meeting-occurrence.helper.js';

/** Подготовленный контекст пост-масочной фильтрации Контура Б для календаря (#1319). */
export interface CalendarFilterContext {
  matches: <T>(target: T, spec: FilterEvalSpec<T>) => boolean;
}

/**
 * Резолвит `viewId` и все `ActorToken` из `[viewTree, filterTree]` одним батчем
 * и возвращает предикат `matches(target, spec)` для пост-масочной оценки записей.
 */
export async function resolveCalendarFilterContext(input: {
  entity: Extract<ListEntity, 'meeting' | 'resource_booking'>;
  viewId?: string;
  filterTree?: FilterGroup;
  user: AuthUser;
  savedViews?: SavedViewReader;
  actorResolver?: FilterActorResolver;
}): Promise<CalendarFilterContext | null> {
  if (!input.viewId && !input.filterTree) return null;

  const viewTree: FilterGroup | null =
    input.viewId && input.savedViews
      ? await input.savedViews.resolveFilterTree(input.viewId, input.entity, input.user)
      : null;

  const tokens = extractActorTokens([viewTree, input.filterTree]);
  const resolvedActors: ResolvedActorResult =
    tokens.length > 0 && input.actorResolver
      ? await input.actorResolver.resolveTokens(input.user, tokens)
      : EMPTY_RESOLVED_ACTORS;

  const now = new Date();
  return {
    matches: <T>(target: T, spec: FilterEvalSpec<T>): boolean => {
      if (
        viewTree &&
        !evalFilterTree(viewTree, target, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: true,
        })
      ) {
        return false;
      }
      if (
        input.filterTree &&
        !evalFilterTree(input.filterTree, target, spec, resolvedActors, now, {
          tolerateUnknownCustomFields: false,
        })
      ) {
        return false;
      }
      return true;
    },
  };
}

/** Проекция встречи после маскировки `opaqueBusy` для оценки `evalFilterTree`. */
export interface MeetingFilterTarget {
  title: string | null;
  rsvpStatus: string | null;
  organizerId: string | null;
  attendeeIds: readonly string[];
  resourceIds: readonly string[];
  visibility: 'default' | 'private' | null;
  repeating: boolean | null;
}

/** Строит проекцию видимой встречи (`opaqueBusy: false`) для фильтрации. */
export function visibleMeetingFilterTarget(
  summary: MeetingSummary,
  occ: ResolvedOccurrence,
  resources: readonly MeetingResource[],
): MeetingFilterTarget {
  return {
    title: summary.title,
    rsvpStatus: summary.rsvpStatus,
    organizerId: occ.event.organizerId,
    attendeeIds: occ.attendees.map((a) => a.userId),
    resourceIds: resources.map((r) => r.resourceId),
    visibility: summary.visibility,
    repeating: summary.repeating,
  };
}

/** Строит замаскированную проекцию чужой занятости (`opaqueBusy: true`) без утечки деталей (I-F4). */
export function maskedMeetingFilterTarget(): MeetingFilterTarget {
  return {
    title: null,
    rsvpStatus: null,
    organizerId: null,
    attendeeIds: [],
    resourceIds: [],
    visibility: null,
    repeating: null,
  };
}

/** Спецификация системных полей сущности `meeting` (`LIST_SYSTEM_FIELDS_BY_ENTITY.meeting`). */
export const MEETING_FILTER_EVAL_SPEC: FilterEvalSpec<MeetingFilterTarget> = {
  fields: {
    title: { kind: 'scalar', get: (m) => m.title },
    rsvpStatus: { kind: 'scalar', get: (m) => m.rsvpStatus },
    organizer: { kind: 'actor', get: (m) => m.organizerId },
    attendee: { kind: 'actor', get: (m) => m.attendeeIds },
    resource: { kind: 'array', get: (m) => m.resourceIds },
    visibility: { kind: 'scalar', get: (m) => m.visibility },
    repeating: { kind: 'boolean', get: (m) => m.repeating },
  },
};

/** Проекция уже замаскированного бронирования ресурса для оценки `evalFilterTree`. */
export interface BookingFilterTarget {
  dto: ResourceBooking;
  ownerUserId: string | null;
  resourceStatus: string | null;
}

/** Собирает проекцию бронирования строго из выходного DTO презентера и метаданных ресурса. */
export function bookingFilterTarget(
  dto: ResourceBooking,
  row?: { resource?: { ownerUserId?: string | null; status?: string | null } },
): BookingFilterTarget {
  return {
    dto,
    ownerUserId: row?.resource?.ownerUserId ?? null,
    resourceStatus: row?.resource?.status ?? null,
  };
}

/** Спецификация системных полей и `cf.*` сущности `resource_booking` (`LIST_SYSTEM_FIELDS_BY_ENTITY.resource_booking`). */
export const BOOKING_FILTER_EVAL_SPEC: FilterEvalSpec<BookingFilterTarget> = {
  fields: {
    title: { kind: 'scalar', get: (b) => b.dto.title },
    typeId: { kind: 'scalar', get: (b) => b.dto.resourceTypeId },
    resourceId: { kind: 'scalar', get: (b) => b.dto.resourceId },
    status: { kind: 'scalar', get: (b) => b.dto.status },
    holderUserId: { kind: 'actor', get: (b) => b.dto.holderUserId },
    ownerUserId: { kind: 'actor', get: (b) => b.ownerUserId },
    resourceStatus: { kind: 'scalar', get: (b) => b.resourceStatus },
    openEnded: { kind: 'boolean', get: (b) => b.dto.endsAt === null },
    linkedToMeeting: { kind: 'boolean', get: (b) => b.dto.eventId !== null },
  },
  getCustomFields: (b) => b.dto.customFields,
};
