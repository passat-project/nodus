import { Inject, Injectable, Optional } from '@nestjs/common';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  searchLayoutVariants,
  ui,
  type AuthUser,
  type CalendarBirthdays,
  type CalendarDeadlines,
  type CalendarWindow,
  type ListMeetingsQuery,
  type ListMeetingsResponse,
  type MeetingDetail,
  type MeetingItem,
  type UserRef,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { decodeCursor, encodeCursor } from '../../../core/pagination/cursor.util.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../../core/ports/filter-actor-resolver.port.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import {
  TASK_DEADLINE_READER,
  type TaskDeadlineReader,
} from '../../tasks/ports/task-deadline-reader.port.js';
import {
  SAVED_VIEW_READER,
  type SavedViewReader,
} from '../../views/ports/saved-view-reader.port.js';
import { hasCalendarManageAll } from '../calendar-access.service.js';
import {
  MEETING_FILTER_EVAL_SPEC,
  maskedMeetingFilterTarget,
  resolveCalendarFilterContext,
  visibleMeetingFilterTarget,
  type MeetingFilterTarget,
} from '../calendar-filter.helper.js';
import { ResourcesRepository } from '../resources/resources.repository.js';
import {
  buildMeetingDetailDto,
  buildMeetingResourcesDto,
  buildMeetingSummaryDto,
  expandEventInWindow,
  resolveTargetOccurrence,
  type ResolvedOccurrence,
} from './meeting-occurrence.helper.js';
import { MeetingsRepository } from './meetings.repository.js';

/** Схема курсора режима `view=list`: детерминированный ключ `(startsAt, id, occurrenceStart)`. */
const listCursorSchema = z.object({
  startsAt: z.string(),
  id: z.string().uuid(),
  occurrenceStart: z.string(),
});

/** Детерминированное сравнение двух вхождений для сетки, очереди месяца и курсорного списка. */
function compareOccurrences(a: ResolvedOccurrence, b: ResolvedOccurrence): number {
  return (
    Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
    a.event.id.localeCompare(b.event.id) ||
    Date.parse(a.occurrenceStart) - Date.parse(b.occurrenceStart)
  );
}

/** Извлекает дату `YYYY-MM-DD` в часовом поясе `Europe/Minsk` из UTC ISO-строки. */
function minskIsoDate(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Minsk',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '01';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Сервис чтения календаря встреч и опциональных слоёв (#471 Р2/Р4/Р5):
 * - оконная выборка (`day/week/month`) и курсорный список (`view=list`);
 * - карточка встречи с приватностью (`404` постороннему, `opaqueBusy` админу на чужой `private`);
 * - слои крайних сроков задач и дней рождения (без года рождения, с проверкой `directory.read`).
 */
@Injectable()
export class MeetingsQueryService {
  constructor(
    private readonly repo: MeetingsRepository,
    private readonly resourcesRepo: ResourcesRepository,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
    @Inject(TASK_DEADLINE_READER) private readonly taskDeadlinesReader: TaskDeadlineReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  /** Возвращает встречи в окне `[from, to)` с опциональным наложением занятости коллеги. */
  async list(user: AuthUser, query: ListMeetingsQuery): Promise<ListMeetingsResponse> {
    const filterCtx = await resolveCalendarFilterContext({
      entity: 'meeting',
      viewId: query.viewId,
      filterTree: query.filterTree,
      user,
      savedViews: this.savedViews,
      actorResolver: this.actorResolver,
    });
    const canManageAll = hasCalendarManageAll(user);
    const includeMine = query.includeMine !== false;
    const includeCompany = query.includeCompany !== false;
    const userIds: string[] = [];
    if (includeMine) userIds.push(user.id);
    if (query.colleagueId && query.colleagueId !== user.id) userIds.push(query.colleagueId);

    const events = await this.repo.findInWindow(new Date(query.from), new Date(query.to), {
      userIds,
      includeCompany,
    });
    const expanded = events
      .flatMap((event) => expandEventInWindow(event, { from: query.from, to: query.to }))
      .sort(compareOccurrences);

    const eventIds = [...new Set(expanded.map((o) => o.event.id))];
    const occDates = [...new Set(expanded.map((o) => o.occurrenceStart))].map((s) => new Date(s));
    const bookings = await this.repo.findBookingsForWindow(eventIds, occDates);
    const resourceNames = await this.loadResourceNames(expanded);
    const searchVariants = query.search?.trim()
      ? searchLayoutVariants(query.search).map((v) => v.toLowerCase())
      : [undefined];

    const collectVisible = (needle: string | undefined) => {
      const matched: Array<{
        item: MeetingItem;
        filterTarget: MeetingFilterTarget;
        key: { startsAt: string; id: string; occurrenceStart: string };
      }> = [];
      for (const occ of expanded) {
        const mine = occ.attendees.some((a) => a.userId === user.id);
        const colleague =
          Boolean(query.colleagueId) &&
          occ.attendees.some((a) => a.userId === query.colleagueId && a.status !== 'declined');
        const visibleOwn = occ.isCompanyEvent ? includeCompany : mine && includeMine;

        if (!visibleOwn) {
          // Чужие opaqueBusy не включаются в курсорный список (защита от утечки eventId в nextCursor).
          if (query.view === 'list' || !colleague || occ.isCompanyEvent || mine || needle) continue;
          const maskedItem: Extract<MeetingItem, { opaqueBusy: true }> = {
            opaqueBusy: true,
            startsAt: occ.startsAt,
            endsAt: occ.endsAt,
            ...(canManageAll && occ.visibility === 'private'
              ? {
                  id: occ.event.id,
                  occurrenceStart: occ.occurrenceStart,
                  repeating: Boolean(occ.recurrence),
                  canAdminCancel: true as const,
                }
              : {}),
          };
          matched.push({
            item: maskedItem,
            filterTarget: maskedMeetingFilterTarget(),
            key: { startsAt: occ.startsAt, id: occ.event.id, occurrenceStart: occ.occurrenceStart },
          });
          continue;
        }

        if (needle && !occ.title.toLowerCase().includes(needle)) continue;
        const resDto = buildMeetingResourcesDto(occ, bookings, resourceNames);
        const summary = buildMeetingSummaryDto(occ, user.id, canManageAll, resDto);
        matched.push({
          item: summary,
          filterTarget: visibleMeetingFilterTarget(summary, occ, resDto),
          key: { startsAt: occ.startsAt, id: occ.event.id, occurrenceStart: occ.occurrenceStart },
        });
      }
      // Пост-масочная оценка (I-F4): строго после маскировки opaqueBusy и строго до курсора/лимита.
      return filterCtx
        ? matched.filter((entry) => filterCtx.matches(entry.filterTarget, MEETING_FILTER_EVAL_SPEC))
        : matched;
    };

    // Fallback по раскладке клавиатуры только при 0 совпадений исходного поиска (#1807).
    let filteredByTree = collectVisible(searchVariants[0]);
    if (filteredByTree.length === 0 && searchVariants[1]) {
      filteredByTree = collectVisible(searchVariants[1]);
    }

    if (query.view !== 'list') {
      return { items: filteredByTree.map((m) => m.item), nextCursor: null };
    }

    const cursor = query.cursor ? decodeCursor(query.cursor, listCursorSchema) : undefined;
    const filtered = cursor
      ? filteredByTree.filter(({ key }) => {
          const cmp =
            Date.parse(key.startsAt) - Date.parse(cursor.startsAt) ||
            key.id.localeCompare(cursor.id) ||
            Date.parse(key.occurrenceStart) - Date.parse(cursor.occurrenceStart);
          return cmp > 0;
        })
      : filteredByTree;
    const limit = query.limit ?? 50;
    const page = filtered.slice(0, limit);
    const hasMore = filtered.length > limit;
    const last = page.at(-1);
    return {
      items: page.map((p) => p.item),
      nextCursor: hasMore && last ? encodeCursor(last.key) : null,
    };
  }

  /** Возвращает карточку встречи по ID и опциональному `occurrenceStart` с контролем приватности. */
  async getById(user: AuthUser, id: string, occurrenceStart?: string): Promise<MeetingDetail> {
    const event = await this.repo.findById(id);
    if (!event) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
    }
    const occ = resolveTargetOccurrence(event, occurrenceStart);
    if (!occ) {
      throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
    }

    const canManageAll = hasCalendarManageAll(user);
    const isParticipant = occ.attendees.some((a) => a.userId === user.id);
    if (!isParticipant && !occ.isCompanyEvent) {
      if (!canManageAll) {
        throw new DomainException(ErrorCode.CALENDAR_EVENT_NOT_FOUND, ui.calendar.meetings.missing);
      }
      if (occ.visibility === 'private') {
        return {
          opaqueBusy: true,
          id: event.id,
          occurrenceStart: occ.occurrenceStart,
          repeating: Boolean(occ.recurrence),
          startsAt: occ.startsAt,
          endsAt: occ.endsAt,
          canAdminCancel: true,
        };
      }
    }

    const [bookings, resourceNames, userMap] = await Promise.all([
      this.repo.findBookingsForWindow([event.id], [new Date(occ.occurrenceStart)]),
      this.loadResourceNames([occ]),
      this.loadUserRefs([event.organizerId, ...occ.attendees.map((a) => a.userId)]),
    ]);
    const resDto = buildMeetingResourcesDto(occ, bookings, resourceNames);
    return buildMeetingDetailDto(
      occ,
      user.id,
      canManageAll,
      userMap,
      ui.calendar.meetings.deleted,
      resDto,
    );
  }

  /** Опциональный слой крайних сроков открытых задач актёра (`GET /calendar/layers/task-deadlines`). */
  async taskDeadlines(user: AuthUser, window: CalendarWindow): Promise<CalendarDeadlines> {
    const items = await this.taskDeadlinesReader.listDeadlinesForActor(
      user,
      new Date(window.from),
      new Date(window.to),
    );
    return {
      items: items.map((item) => ({
        id: item.id,
        number: item.number,
        title: item.title,
        deadline: item.deadline,
      })),
    };
  }

  /**
   * Опциональный слой дней рождения (`GET /calendar/layers/birthdays`):
   * fail-closed без `Permission.DIRECTORY_READ`, год рождения никогда не покидает сервер.
   */
  async birthdays(user: AuthUser, window: CalendarWindow): Promise<CalendarBirthdays> {
    if (!user.permissions.includes(Permission.DIRECTORY_READ)) {
      return { items: [] };
    }
    const fromDate = minskIsoDate(window.from);
    const toDate = minskIsoDate(new Date(Date.parse(window.to) - 1).toISOString());
    const items = await this.users.findBirthdaysInRange(fromDate, toDate);
    return { items };
  }

  /** Загружает карту имён ресурсов для `outside_horizon` / `skipped` вхождений без N+1. */
  private async loadResourceNames(
    occurrences: readonly ResolvedOccurrence[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(occurrences.flatMap((o) => o.resources.map((r) => r.resourceId)))];
    if (ids.length === 0) return new Map();
    const rows = await this.resourcesRepo.findAll({ includeArchived: true });
    const wanted = new Set(ids);
    const map = new Map<string, string>();
    for (const r of rows) {
      if (wanted.has(r.id)) map.set(r.id, r.name);
    }
    return map;
  }

  /** Загружает профили участников (включая уволенных для отображения истории). */
  private async loadUserRefs(ids: readonly string[]): Promise<Map<string, UserRef>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const refs = await this.users.findRefs(unique);
    return new Map(refs.map((ref) => [ref.id, ref]));
  }
}
