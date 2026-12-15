import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  ABSENCE_EVENTS,
  ABSENCE_MAX_DAYS,
  EMPTY_UNREAD_BUCKETS,
  PAGINATION_DEFAULT_LIMIT,
  absenceOverlapDays,
  addUnreadBuckets,
  classifyAbsenceUrgency,
  computeEmployeeSeenTier,
  maxAbsenceReminderHorizonDays,
  planVacationAdjust,
  shiftAbsenceDate,
  type AbsenceCounters,
  type AbsenceRequestItem,
  type AbsenceRequestsQuery,
  type AbsenceRequestsRange,
  type AbsenceRequestsResponse,
  type AbsenceRequestsTab,
  type AbsenceUrgencyInfo,
  type AuthUser,
  type MarkAbsenceRequestsSeenBody,
  type OverlappingVacationRef,
  type UnreadBuckets,
  type UserRef,
} from '@nodus/contracts';

import { TransactionRunner } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { decodeCursor, encodeCursor } from '../../core/pagination/cursor.util.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { companyDate } from '../../core/time/company-time.js';
import { AbsenceAccessService } from './absence-access.service.js';
import {
  AbsenceRequestsRepository,
  type AbsenceWithEmployeeRecord,
} from './absence-requests.repository.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesSettingsService } from './absences-settings.service.js';
import { AbsencesRepository, type AbsenceRecord } from './absences.repository.js';

const REQUESTS_LIST_SLICE = 500;
const cursorSchema = z.object({ offset: z.number().int().min(0) });

interface PreparedRow {
  row: AbsenceWithEmployeeRecord;
  urgency: AbsenceUrgencyInfo;
  unread: boolean;
}

/**
 * Очередь заявок на отсутствия, 4-уровневые счётчики и отметка прочтения (#1485):
 * - `counters` — срез по «Входящие» (`inbox`) и «Мои» (`mine`);
 * - `list` — пагинированный список с батч-подсчётом пересечений по отделу и ст. 171 ТК РБ;
 * - `markSeen` — атомарная фиксация уровня прочтения с защитой от гонок по `status`.
 */
@Injectable()
export class AbsencesRequestsService {
  constructor(
    private readonly requestsRepo: AbsenceRequestsRepository,
    private readonly absences: AbsencesRepository,
    private readonly queries: AbsencesQueryService,
    private readonly access: AbsenceAccessService,
    private readonly settingsService: AbsencesSettingsService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  /** 4-уровневые счётчики (`buckets = inbox + mine`) и флаг доступа ко вкладке «Входящие». */
  async counters(actor: AuthUser, now: Date = new Date()): Promise<AbsenceCounters> {
    const [scope, settings] = await Promise.all([
      this.access.scopeOf(actor),
      this.settingsService.get(),
    ]);
    const today = companyDate(now);
    const maxStartDate = shiftAbsenceDate(today, maxAbsenceReminderHorizonDays(settings));
    const inbox: UnreadBuckets = { ...EMPTY_UNREAD_BUCKETS };
    const mine: UnreadBuckets = { ...EMPTY_UNREAD_BUCKETS };

    if (scope.canApprove && (scope.all || scope.subordinateIds.size > 0)) {
      const rows = await this.requestsRepo.findActivePlannedForInboxCounters({
        userIds: scope.all ? undefined : [...scope.subordinateIds],
        maxStartDate,
      });
      for (const row of rows) {
        const urgency = classifyAbsenceUrgency(row, settings, today, now);
        if (urgency.isUrgent) inbox.important += 1;
        else if (urgency.inReminderWindow) inbox.normal += 1;
      }
    }

    const mineRows = await this.requestsRepo.findMineForCounters(actor.id, maxStartDate);
    for (const row of mineRows) {
      const tier = computeEmployeeSeenTier(row, settings, today, now);
      if (tier === null || row.employeeSeenTier === tier) continue;
      if (tier === 'rejected' || tier === 'planned_urgent') mine.important += 1;
      else if (tier === 'planned_normal') mine.normal += 1;
      else if (tier === 'confirmed') mine.quiet += 1;
    }
    return {
      buckets: addUnreadBuckets(inbox, mine),
      inbox,
      mine,
      canApprove: scope.canApprove === true,
    };
  }

  /** Пагинированный список заявок для вкладок «Входящие» и «Мои». */
  async list(
    query: AbsenceRequestsQuery,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<AbsenceRequestsResponse> {
    const scope = await this.access.scopeOf(actor);
    if (query.tab === 'inbox' && !scope.canApprove) {
      throw DomainException.forbidden('Approval permission required');
    }
    const settings = await this.settingsService.get();
    const today = companyDate(now);
    const limit = query.limit ?? PAGINATION_DEFAULT_LIMIT;
    const offset = query.cursor ? decodeCursor(query.cursor, cursorSchema).offset : 0;
    const status = query.status === 'all' ? undefined : query.status;
    let prepared: PreparedRow[];

    if (query.tab === 'inbox') {
      if (!scope.all && scope.subordinateIds.size === 0) return { items: [], nextCursor: null };
      const departmentUserIds = await this.resolveDepartmentUserIds(query.departmentId);
      if (departmentUserIds !== undefined && departmentUserIds.length === 0)
        return { items: [], nextCursor: null };
      const rows = await this.requestsRepo.findInboxRequests({
        userIds: scope.all ? undefined : [...scope.subordinateIds],
        departmentUserIds,
        noDepartmentOnly: query.departmentId === 'no-department',
        status,
        type: query.type,
        search: query.search,
        take: REQUESTS_LIST_SLICE,
      });
      prepared = rows
        .map((row) => ({
          row,
          urgency: classifyAbsenceUrgency(row, settings, today, now),
          unread: false,
        }))
        .filter((x) => matchesRange(x.row, query.range, x.urgency, false, today, 'inbox'));
    } else {
      const rows = await this.requestsRepo.findMineRequests({
        userId: actor.id,
        status,
        type: query.type,
        take: REQUESTS_LIST_SLICE,
      });
      prepared = rows
        .map((row) => {
          const urgency = classifyAbsenceUrgency(row, settings, today, now);
          const tier = computeEmployeeSeenTier(row, settings, today, now);
          return { row, urgency, unread: tier !== null && row.employeeSeenTier !== tier };
        })
        .filter((x) => matchesRange(x.row, query.range, x.urgency, x.unread, today, 'mine'))
        .sort(compareMineRows);
    }

    const page = prepared.slice(offset, offset + limit);
    const nextCursor =
      prepared.length > offset + limit ? encodeCursor({ offset: offset + limit }) : null;
    if (page.length === 0) return { items: [], nextCursor };
    return { items: await this.enrichPage(page, query.tab, scope, today), nextCursor };
  }

  /** Атомарная отметка просмотра заявок сотрудником с публикацией `counters_changed`. */
  async markSeen(
    dto: MarkAbsenceRequestsSeenBody,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<void> {
    const settings = await this.settingsService.get();
    const today = companyDate(now);
    const maxStartDate = shiftAbsenceDate(today, maxAbsenceReminderHorizonDays(settings));
    const rows =
      'all' in dto
        ? await this.requestsRepo.findMineForCounters(actor.id, maxStartDate)
        : await this.requestsRepo.findOwnedByIds(actor.id, dto.ids);
    if (rows.length === 0) return;

    await this.txRunner.run(async (tx) => {
      let updatedCount = 0;
      for (const row of rows) {
        const tier = computeEmployeeSeenTier(row, settings, today, now);
        if (tier === null || row.employeeSeenTier === tier) continue;
        updatedCount += await this.requestsRepo.markEmployeeSeenIfStatusMatches(
          row.id,
          actor.id,
          row.status,
          tier,
          now,
          tx,
        );
      }
      if (updatedCount > 0) {
        await this.eventBus.emit(
          tx,
          ABSENCE_EVENTS.COUNTERS_CHANGED,
          { audience: [actor.id], reason: 'seen' },
          { actorId: actor.id, aggregateType: 'absence', aggregateId: actor.id },
        );
      }
    });
  }

  private async resolveDepartmentUserIds(
    departmentId: AbsenceRequestsQuery['departmentId'],
  ): Promise<string[] | undefined> {
    if (!departmentId || departmentId === 'no-department') return undefined;
    if (this.profiles.findIdsByDepartments)
      return this.profiles.findIdsByDepartments([departmentId]);
    if (this.profiles.findIdsByDepartment) return this.profiles.findIdsByDepartment(departmentId);
    return [];
  }

  /** Батч-обогащение текущей страницы: DTO, профили, пересечения по отделу и отпускам (ст. 171). */
  private async enrichPage(
    page: readonly PreparedRow[],
    tab: AbsenceRequestsTab,
    scope: Awaited<ReturnType<AbsenceAccessService['scopeOf']>>,
    today: string,
  ): Promise<AbsenceRequestItem[]> {
    const records = page.map((x) => x.row);
    const employeeIds = [...new Set(records.map((r) => r.userId))];
    const [dtos, refs] = await Promise.all([
      this.queries.toDtos(records, scope),
      this.profiles.findRefs(employeeIds),
    ]);
    const refMap = new Map<string, UserRef>(refs.map((r) => [r.id, r]));
    const peers = tab === 'inbox' ? await this.loadDepartmentPeers(records) : [];
    const vacations = tab === 'inbox' ? await this.loadConfirmedVacations(records, today) : [];

    return page.map(({ row, urgency, unread }, idx) => ({
      absence: dtos[idx]!,
      employee: refMap.get(row.userId) ?? {
        id: row.employee.id,
        displayName: row.employee.displayName,
        avatarUrl: row.employee.avatarUrl,
      },
      departmentId: row.employee.departmentId,
      departmentName: row.employee.departmentName,
      urgency: urgency.urgency,
      daysUntilStart: urgency.daysUntilStart,
      unread,
      departmentOverlapCount:
        tab === 'inbox' && row.status === 'planned' ? countDepartmentOverlaps(row, peers) : 0,
      overlappingVacations:
        tab === 'inbox' && row.type === 'sick' && row.status === 'planned'
          ? findOverlappingVacations(row, vacations)
          : [],
    }));
  }

  private async loadDepartmentPeers(records: readonly AbsenceWithEmployeeRecord[]) {
    const planned = records.filter(
      (r) => r.status === 'planned' && r.employee.departmentId !== null,
    );
    if (planned.length === 0) return [];
    const deptIds = [...new Set(planned.map((r) => r.employee.departmentId!))];
    const minFrom = planned.reduce(
      (min, r) => (r.startDate < min ? r.startDate : min),
      planned[0]!.startDate,
    );
    const maxTo = planned.some((r) => r.endDate === null)
      ? null
      : planned.reduce((max, r) => (r.endDate! > max ? r.endDate! : max), planned[0]!.endDate!);
    return this.requestsRepo.findDepartmentPeerAbsences(deptIds, minFrom, maxTo);
  }

  private async loadConfirmedVacations(
    records: readonly AbsenceWithEmployeeRecord[],
    today: string,
  ): Promise<AbsenceRecord[]> {
    const sick = records.filter((r) => r.type === 'sick' && r.status === 'planned');
    if (sick.length === 0) return [];
    const userIds = [...new Set(sick.map((r) => r.userId))];
    const minFrom = sick.reduce(
      (min, r) => (r.startDate < min ? r.startDate : min),
      sick[0]!.startDate,
    );
    const maxStart = sick.reduce(
      (max, r) => (r.startDate > max ? r.startDate : max),
      sick[0]!.startDate,
    );
    const maxEnd = sick.some((r) => r.endDate === null)
      ? shiftAbsenceDate(maxStart > today ? maxStart : today, ABSENCE_MAX_DAYS)
      : sick.reduce((max, r) => (r.endDate! > max ? r.endDate! : max), sick[0]!.endDate!);
    return this.absences.findWindow(minFrom, maxEnd, {
      userIds,
      type: 'vacation',
      status: 'confirmed',
    });
  }
}

function matchesRange(
  row: Pick<AbsenceRecord, 'status' | 'startDate'>,
  range: AbsenceRequestsRange,
  urgency: AbsenceUrgencyInfo,
  unread: boolean,
  today: string,
  tab: AbsenceRequestsTab,
): boolean {
  if (range === 'all') return true;
  if (range === 'urgent') {
    return tab === 'inbox'
      ? row.status === 'planned' && urgency.isUrgent
      : (row.status === 'planned' && urgency.isUrgent) || (row.status === 'rejected' && unread);
  }
  const horizon = shiftAbsenceDate(today, range === 'week' ? 7 : 30);
  return row.status === 'planned'
    ? row.startDate <= horizon
    : row.startDate >= today && row.startDate <= horizon;
}

function compareMineRows(a: PreparedRow, b: PreparedRow): number {
  if (a.unread !== b.unread) return a.unread ? -1 : 1;
  const aDec = a.row.decidedAt?.getTime() ?? null;
  const bDec = b.row.decidedAt?.getTime() ?? null;
  if (aDec !== bDec) return aDec === null ? 1 : bDec === null ? -1 : bDec - aDec;
  return a.row.startDate.localeCompare(b.row.startDate) || a.row.id.localeCompare(b.row.id);
}

function countDepartmentOverlaps(
  item: AbsenceWithEmployeeRecord,
  peers: readonly {
    userId: string;
    departmentId: string;
    startDate: string;
    endDate: string | null;
  }[],
): number {
  const deptId = item.employee.departmentId;
  if (!deptId) return 0;
  const users = new Set<string>();
  for (const peer of peers) {
    if (peer.departmentId !== deptId || peer.userId === item.userId) continue;
    const startsBeforeEnd = item.endDate === null || peer.startDate <= item.endDate;
    const endsAfterStart = peer.endDate === null || peer.endDate >= item.startDate;
    if (startsBeforeEnd && endsAfterStart) users.add(peer.userId);
  }
  return users.size;
}

function findOverlappingVacations(
  sick: AbsenceWithEmployeeRecord,
  vacations: readonly AbsenceRecord[],
): OverlappingVacationRef[] {
  const result: OverlappingVacationRef[] = [];
  for (const vac of vacations) {
    if (vac.userId !== sick.userId || vac.endDate === null) continue;
    const overlapDays = absenceOverlapDays(sick, vac.startDate, vac.endDate);
    if (overlapDays <= 0) continue;
    result.push({
      id: vac.id,
      startDate: vac.startDate,
      endDate: vac.endDate,
      overlapDays,
      canCut: planVacationAdjust('cut', sick, [vac]).length > 0,
    });
  }
  return result;
}
