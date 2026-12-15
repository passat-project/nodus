import {
  EMPTY_UNREAD_BUCKETS,
  absenceOverlapDays,
  addUnreadBuckets,
  canApproveAbsence,
  classifyAbsenceUrgency,
  computeEmployeeSeenTier,
  planVacationAdjust,
  shiftAbsenceDate,
  type AbsenceCounters,
  type AbsenceRequestItem,
  type AbsenceRequestsQuery,
  type AbsenceRequestsResponse,
  type AbsenceViewerScope,
  type MarkAbsenceRequestsSeenBody,
  type OverlappingVacationRef,
} from '@nodus/contracts';

import { demoAbsences, type MockAbsence } from '../../mocks/data/absences.js';
import { demoDepartments } from '../../mocks/data/departments.js';
import { demoUserListItems } from '../../mocks/data/users.js';
import { localDay } from '../absence-status-store.js';
import { mockAbsenceSettings, toMockAbsenceDto } from './absences-mock-model.js';

/** Проверяет пересечение двух интервалов дат (поддерживает открытый конец `null`). */
function intervalsOverlap(
  a: { startDate: string; endDate: string | null },
  b: { startDate: string; endDate: string | null },
): boolean {
  const aEndsBeforeB = a.endDate !== null && a.endDate < b.startDate;
  const bEndsBeforeA = b.endDate !== null && b.endDate < a.startDate;
  return !aEndsBeforeB && !bEndsBeforeA;
}

/** Считает календарные дни между `fromIso` и `toIso` (отрицательное — просрочено). */
function diffCalendarDays(fromIso: string, toIso: string): number {
  const fromMs = Date.parse(`${fromIso}T00:00:00Z`);
  const toMs = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((toMs - fromMs) / 86_400_000);
}

/** Собирает множество подразделения и всех его потомков для фильтрации `departmentId`. */
function departmentSubtreeIds(rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const dept of demoDepartments) {
      if (dept.parentId && result.has(dept.parentId) && !result.has(dept.id)) {
        result.add(dept.id);
        grew = true;
      }
    }
  }
  return result;
}

/** Паритет `GET /api/v1/absences/counters` на мок-данных (#1485). */
export function mockAbsenceCounters(scope: AbsenceViewerScope): AbsenceCounters {
  const now = new Date();
  const today = localDay(now);
  const inbox = { ...EMPTY_UNREAD_BUCKETS };
  const mine = { ...EMPTY_UNREAD_BUCKETS };
  const activeUserIds = new Set(
    demoUserListItems.filter((user) => user.status === 'active').map((user) => user.id),
  );

  for (const record of demoAbsences) {
    if (record.type === 'absenteeism') continue;
    const classified = classifyAbsenceUrgency(record, mockAbsenceSettings, today);

    if (
      scope.canApprove &&
      record.status === 'planned' &&
      activeUserIds.has(record.userId) &&
      canApproveAbsence(scope, record.userId)
    ) {
      if (classified.isUrgent) inbox.important += 1;
      else if (classified.inReminderWindow) inbox.normal += 1;
    }

    if (record.userId === scope.actorId) {
      const currentTier = computeEmployeeSeenTier(record, mockAbsenceSettings, today);
      if (currentTier !== null && record.employeeSeenTier !== currentTier) {
        if (currentTier === 'rejected' || currentTier === 'planned_urgent') mine.important += 1;
        else if (currentTier === 'planned_normal') mine.normal += 1;
        else if (currentTier === 'confirmed') mine.quiet += 1;
      }
    }
  }

  return {
    buckets: addUnreadBuckets(inbox, mine),
    inbox,
    mine,
    canApprove: Boolean(scope.canApprove),
  };
}

/** Считает пересечения в отделе и пересекающиеся `confirmed`-отпуска для строки `inbox`. */
function inboxEnrichment(record: MockAbsence, departmentId: string | null) {
  let departmentOverlapCount = 0;
  if (record.status === 'planned' && departmentId !== null) {
    const colleagueIds = new Set(
      demoUserListItems
        .filter(
          (user) =>
            user.status === 'active' &&
            user.departmentId === departmentId &&
            user.id !== record.userId,
        )
        .map((user) => user.id),
    );
    const overlappingUsers = new Set<string>();
    for (const other of demoAbsences) {
      if (other.status === 'rejected' || !colleagueIds.has(other.userId)) continue;
      if (intervalsOverlap(record, other)) overlappingUsers.add(other.userId);
    }
    departmentOverlapCount = overlappingUsers.size;
  }

  const overlappingVacations: OverlappingVacationRef[] = [];
  if (record.status === 'planned' && record.type === 'sick') {
    for (const vac of demoAbsences) {
      if (
        vac.userId !== record.userId ||
        vac.type !== 'vacation' ||
        vac.status !== 'confirmed' ||
        vac.endDate === null
      ) {
        continue;
      }
      const overlapDays = absenceOverlapDays(record, vac.startDate, vac.endDate);
      if (overlapDays === 0) continue;
      const canCut = planVacationAdjust('cut', record, [vac]).length > 0;
      overlappingVacations.push({
        id: vac.id,
        startDate: vac.startDate,
        endDate: vac.endDate,
        overlapDays,
        canCut,
      });
    }
  }
  return { departmentOverlapCount, overlappingVacations };
}

/** Паритет `GET /api/v1/absences/requests` на мок-данных (#1485). */
export function mockAbsenceRequests(
  scope: AbsenceViewerScope,
  query: AbsenceRequestsQuery,
): AbsenceRequestsResponse {
  const now = new Date();
  const today = localDay(now);
  const weekCutoff = shiftAbsenceDate(today, 7);
  const monthCutoff = shiftAbsenceDate(today, 30);
  const usersById = new Map(demoUserListItems.map((user) => [user.id, user] as const));
  const deptById = new Map(demoDepartments.map((dept) => [dept.id, dept.name] as const));
  const deptSubtree =
    query.departmentId && query.departmentId !== 'no-department'
      ? departmentSubtreeIds(query.departmentId)
      : null;
  const needle = query.search?.trim().toLowerCase() ?? '';

  const rows: AbsenceRequestItem[] = [];
  for (const record of demoAbsences) {
    if (record.type === 'absenteeism') continue;
    const employee = usersById.get(record.userId);
    if (!employee) continue;

    if (query.tab === 'inbox') {
      if (employee.status !== 'active' || !canApproveAbsence(scope, record.userId)) continue;
      if (query.departmentId === 'no-department' && employee.departmentId !== null) continue;
      if (deptSubtree && (!employee.departmentId || !deptSubtree.has(employee.departmentId))) {
        continue;
      }
      if (query.type && record.type !== query.type) continue;
      if (needle && !employee.displayName.toLowerCase().includes(needle)) continue;
    } else if (record.userId !== scope.actorId) {
      continue;
    }

    if (query.status !== 'all' && query.status !== 'active' && record.status !== query.status) {
      continue;
    }
    if (query.status === 'active' && query.tab === 'inbox' && record.status !== 'planned') {
      continue;
    }

    const classified = classifyAbsenceUrgency(record, mockAbsenceSettings, today);
    const currentTier = computeEmployeeSeenTier(record, mockAbsenceSettings, today);
    const unread =
      query.tab === 'mine' && currentTier !== null && record.employeeSeenTier !== currentTier;

    if (query.status === 'active' && query.tab === 'mine') {
      const isActiveMine =
        record.status === 'planned' ||
        unread ||
        (record.status === 'rejected' && record.startDate >= today);
      if (!isActiveMine) continue;
    }

    if (query.range === 'urgent') {
      if (query.tab === 'inbox' && !classified.isUrgent) continue;
      if (
        query.tab === 'mine' &&
        !(
          (record.status === 'planned' && classified.isUrgent) ||
          (record.status === 'rejected' && unread)
        )
      ) {
        continue;
      }
    } else if (query.range === 'week' || query.range === 'month') {
      const limit = query.range === 'week' ? weekCutoff : monthCutoff;
      if (record.status === 'planned') {
        if (record.startDate > limit) continue;
      } else if (record.startDate < today || record.startDate > limit) {
        continue;
      }
    }

    const extra =
      query.tab === 'inbox'
        ? inboxEnrichment(record, employee.departmentId)
        : { departmentOverlapCount: 0, overlappingVacations: [] };

    rows.push({
      absence: toMockAbsenceDto(record, scope),
      employee: {
        id: employee.id,
        displayName: employee.displayName,
        avatarUrl: employee.avatarUrl,
      },
      departmentId: employee.departmentId,
      departmentName: employee.departmentId ? (deptById.get(employee.departmentId) ?? null) : null,
      urgency: classified.urgency,
      daysUntilStart: diffCalendarDays(today, record.startDate),
      unread,
      departmentOverlapCount: extra.departmentOverlapCount,
      overlappingVacations: extra.overlappingVacations,
    });
  }

  if (query.tab === 'inbox') {
    rows.sort(
      (a, b) =>
        a.absence.startDate.localeCompare(b.absence.startDate) ||
        a.absence.createdAt.localeCompare(b.absence.createdAt) ||
        a.absence.id.localeCompare(b.absence.id),
    );
  } else {
    rows.sort((a, b) => {
      if (a.unread !== b.unread) return a.unread ? -1 : 1;
      const aDec = a.absence.decidedAt ?? '';
      const bDec = b.absence.decidedAt ?? '';
      if (aDec !== bDec) return bDec.localeCompare(aDec);
      return (
        a.absence.startDate.localeCompare(b.absence.startDate) ||
        a.absence.id.localeCompare(b.absence.id)
      );
    });
  }

  const offset = query.cursor ? Math.max(0, Number(query.cursor) || 0) : 0;
  const limit = query.limit ?? 50;
  const page = rows.slice(offset, offset + limit);
  const nextCursor = offset + limit < rows.length ? String(offset + limit) : null;
  return { items: page, nextCursor };
}

/** Паритет `POST /api/v1/absences/requests/seen` на мок-данных (#1485). */
export function mockMarkAbsenceRequestsSeen(
  scope: AbsenceViewerScope,
  body: MarkAbsenceRequestsSeenBody,
): void {
  const now = new Date();
  const nowIso = now.toISOString();
  const today = localDay(now);
  const idSet = 'ids' in body ? new Set(body.ids) : null;

  for (const record of demoAbsences) {
    if (record.userId !== scope.actorId || record.type === 'absenteeism') continue;
    if (idSet && !idSet.has(record.id)) continue;
    const tier = computeEmployeeSeenTier(record, mockAbsenceSettings, today);
    if (tier !== null) {
      record.employeeSeenAt = nowIso;
      record.employeeSeenTier = tier;
    }
  }
}
