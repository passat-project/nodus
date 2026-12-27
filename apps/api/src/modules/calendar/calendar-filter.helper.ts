import {
  ErrorCode,
  extractActorTokens,
  type AuthUser,
  type FilterGroup,
  type ListEntity,
  type MeetingResource,
  type MeetingSummary,
  type ResourceBooking,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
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

/** Клиентские виртуальные ключи toggle-слоёв календаря встреч в `SavedView.filterTree` (#1319). */
const MEETING_LAYER_FIELDS = new Set(['mine', 'company', 'deadlines', 'birthdays']);

/** Проверяет применимость всех полей дерева до обхода строк (чтобы пустое окно отдавало 422). */
function assertCalendarTreeFields<T>(
  tree: FilterGroup,
  spec: FilterEvalSpec<T>,
  opts: {
    entity: Extract<ListEntity, 'meeting' | 'resource_booking'>;
    tolerateUnknownCustomFields: boolean;
  },
): void {
  const visit = (items: FilterGroup['items']): void => {
    for (const item of items) {
      if (item.kind === 'group') {
        visit(item.items);
        continue;
      }
      if (opts.entity === 'meeting' && MEETING_LAYER_FIELDS.has(item.field)) {
        continue;
      }
      if (item.field.startsWith('cf.')) {
        if (spec.getCustomFields) continue;
        if (opts.tolerateUnknownCustomFields) continue;
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Filter field is not applicable',
          { field: item.field, reason: 'custom_fields_not_supported' },
          422,
        );
      }
      if (!Object.hasOwn(spec.fields, item.field)) {
        throw new DomainException(
          ErrorCode.LIST_FIELD_INVALID,
          'Filter field is not applicable',
          { field: item.field, reason: 'unknown_field' },
          422,
        );
      }
    }
  };
  visit(tree.items);
}

/** Удаляет клиентские правила слоёв календаря встреч перед серверной оценкой записей. */
function stripMeetingLayerRules(tree: FilterGroup): FilterGroup | null {
  const nextItems: FilterGroup['items'] = [];
  for (const item of tree.items) {
    if (item.kind === 'rule') {
      if (!MEETING_LAYER_FIELDS.has(item.field)) nextItems.push(item);
      continue;
    }
    const subRules = item.items.filter((rule) => !MEETING_LAYER_FIELDS.has(rule.field));
    if (subRules.length > 0) nextItems.push({ ...item, items: subRules });
  }
  return nextItems.length > 0 ? { ...tree, items: nextItems } : null;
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

  const spec = (input.entity === 'meeting'
    ? MEETING_FILTER_EVAL_SPEC
    : BOOKING_FILTER_EVAL_SPEC) as unknown as FilterEvalSpec<unknown>;
  if (viewTree) {
    assertCalendarTreeFields(viewTree, spec, {
      entity: input.entity,
      tolerateUnknownCustomFields: true,
    });
  }
  if (input.filterTree) {
    assertCalendarTreeFields(input.filterTree, spec, {
      entity: input.entity,
      tolerateUnknownCustomFields: false,
    });
  }

  const effectiveViewTree =
    input.entity === 'meeting' && viewTree ? stripMeetingLayerRules(viewTree) : viewTree;
  const effectiveFilterTree =
    input.entity === 'meeting' && input.filterTree
      ? stripMeetingLayerRules(input.filterTree)
      : input.filterTree;

  const tokens = extractActorTokens([effectiveViewTree, effectiveFilterTree]);
  const resolvedActors: ResolvedActorResult =
    tokens.length > 0 && input.actorResolver
      ? await input.actorResolver.resolveTokens(input.user, tokens)
      : EMPTY_RESOLVED_ACTORS;

  const now = new Date();
  return {
    matches: <T>(target: T, targetSpec: FilterEvalSpec<T>): boolean => {
      if (
        effectiveViewTree &&
        !evalFilterTree(effectiveViewTree, target, targetSpec, resolvedActors, now, {
          tolerateUnknownCustomFields: true,
        })
      ) {
        return false;
      }
      if (
        effectiveFilterTree &&
        !evalFilterTree(effectiveFilterTree, target, targetSpec, resolvedActors, now, {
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
    status: {
      kind: 'array',
      // Активная выдача «До возврата» (`endsAt === null && status === 'confirmed'`) матчится
      // как по `'confirmed'`, так и по `'open_ended'` во всех операторах (`eq`/`ne`/`in`/`not_in`, #1919).
      get: (b) =>
        b.dto.endsAt === null && b.dto.status === 'confirmed'
          ? [b.dto.status, 'open_ended']
          : [b.dto.status],
    },
    holderUserId: { kind: 'actor', get: (b) => b.dto.holderUserId },
    ownerUserId: { kind: 'actor', get: (b) => b.ownerUserId },
    resourceStatus: { kind: 'scalar', get: (b) => b.resourceStatus },
    openEnded: { kind: 'boolean', get: (b) => b.dto.endsAt === null },
    linkedToMeeting: { kind: 'boolean', get: (b) => b.dto.eventId !== null },
  },
  getCustomFields: (b) => b.dto.customFields,
};
