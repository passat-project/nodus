import {
  ABSENCE_TYPES,
  PLANNABLE_ABSENCE_TYPES,
  absenceOverlapDays,
  addAbsenceWorkdays,
  planVacationAdjust,
  shiftAbsenceDate,
  type AbsenceRequestsQuery,
  type AbsenceRequestsRange,
  type AbsenceRequestsTab,
  type AbsenceSeenTier,
  type AbsenceSettings,
  type AbsenceStatus,
  type AbsenceType,
  type AbsenceUrgencyInfo,
  type OverlappingVacationRef,
  type PlannableAbsenceType,
} from '@nodus/contracts';

import type { Prisma } from '../../generated/prisma/client.js';
import { toAbsenceDate, toAbsenceRecord, type AbsenceRecord } from './absences.repository.js';

/** Расширенная запись для очереди заявок с метаданными сотрудника и его отдела (#1485). */
export interface AbsenceWithEmployeeRecord extends AbsenceRecord {
  employee: {
    id: string;
    displayName: string;
    avatarUrl: string | null;
    departmentId: string | null;
    departmentName: string | null;
  };
}

/** Подготовленная строка списка заявок с рассчитанной срочностью и признаком прочтения. */
export interface PreparedRequestRow {
  row: AbsenceWithEmployeeRecord;
  urgency: AbsenceUrgencyInfo;
  unread: boolean;
}

/** Активная заявка во вкладке «Мои»: ожидает решения, непрочитана или актуальный отказ. */
export function isActiveMineRequest(
  row: Pick<AbsenceRecord, 'status' | 'startDate'>,
  unread: boolean,
  today: string,
): boolean {
  return (
    row.status === 'planned' || unread || (row.status === 'rejected' && row.startDate >= today)
  );
}

/** Проверяет попадание строки заявки в выбранный фильтр диапазона (`urgent | week | month | all`). */
export function matchesRequestRange(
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

/** Сортировка вкладки «Мои»: непрочитанные сверху, затем по дате решения DESC и дате начала ASC. */
export function compareMineRequestRows(a: PreparedRequestRow, b: PreparedRequestRow): number {
  if (a.unread !== b.unread) return a.unread ? -1 : 1;
  const aDec = a.row.decidedAt?.getTime() ?? null;
  const bDec = b.row.decidedAt?.getTime() ?? null;
  if (aDec !== bDec) return aDec === null ? 1 : bDec === null ? -1 : bDec - aDec;
  return a.row.startDate.localeCompare(b.row.startDate) || a.row.id.localeCompare(b.row.id);
}

/** Подсчитывает число других активных коллег из того же отдела с пересечением в датах. */
export function countDepartmentOverlaps(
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

/** SQL-фильтр диапазона дат для вкладки «Входящие» (#1485). */
export type InboxRangeFilter =
  | {
      kind: 'urgent';
      cutoffsByType: readonly { type: PlannableAbsenceType; maxStartDate: string }[];
    }
  | { kind: 'window'; today: string; horizon: string };

/** Keyset-курсор для пагинации вкладки «Входящие» по lossless-ключу `(startDate ASC, id ASC)`. */
export interface InboxKeysetCursor {
  startDate: string;
  id: string;
}

/** Строит SQL-фильтр диапазона для `findInboxRequests` по срочности и горизонту (#1485). */
export function buildInboxRangeFilter(
  range: AbsenceRequestsQuery['range'],
  settings: Pick<AbsenceSettings, 'rules'>,
  today: string,
): InboxRangeFilter | undefined {
  if (range === 'all') return undefined;
  if (range === 'urgent') {
    return {
      kind: 'urgent',
      cutoffsByType: PLANNABLE_ABSENCE_TYPES.map((type) => ({
        type,
        maxStartDate: addAbsenceWorkdays(today, settings.rules[type].urgentWorkdays),
      })),
    };
  }
  return {
    kind: 'window',
    today,
    horizon: shiftAbsenceDate(today, range === 'week' ? 7 : 30),
  };
}

/** Вычисляет уровень прочтения сотрудника по уже рассчитанной срочности без повторного вызова. */
export function seenTierFromUrgency(
  row: Pick<AbsenceRecord, 'type' | 'status'>,
  urgency: AbsenceUrgencyInfo,
): AbsenceSeenTier | null {
  if (ABSENCE_TYPES[row.type].restricted) return null;
  if (row.status === 'rejected') return 'rejected';
  if (row.status === 'confirmed') return 'confirmed';
  if (urgency.isUrgent) return 'planned_urgent';
  if (urgency.inReminderWindow) return 'planned_normal';
  return null;
}

/** Строит Prisma-условие `where` для выборки вкладки «Входящие» с range-фильтром и keyset-курсором. */
export function buildInboxWhere(params: {
  userIds?: readonly string[];
  departmentUserIds?: readonly string[];
  noDepartmentOnly?: boolean;
  status?: AbsenceStatus;
  type?: AbsenceType;
  search?: string;
  rangeFilter?: InboxRangeFilter;
  after?: InboxKeysetCursor;
}): Prisma.AbsenceWhereInput | null {
  if (params.type === 'absenteeism') return null;
  let effectiveUserIds: string[] | undefined;
  if (params.userIds && params.departmentUserIds) {
    const deptSet = new Set(params.departmentUserIds);
    effectiveUserIds = params.userIds.filter((id) => deptSet.has(id));
  } else if (params.userIds) {
    effectiveUserIds = [...params.userIds];
  } else if (params.departmentUserIds) {
    effectiveUserIds = [...params.departmentUserIds];
  }
  if (effectiveUserIds && effectiveUserIds.length === 0) return null;

  const searchTrim = params.search?.trim();
  const userWhere: Prisma.UserWhereInput = {
    status: 'active',
    ...(params.noDepartmentOnly ? { departmentId: null } : {}),
    ...(searchTrim
      ? {
          OR: [
            { displayName: { contains: searchTrim, mode: 'insensitive' } },
            { lastName: { contains: searchTrim, mode: 'insensitive' } },
            { firstName: { contains: searchTrim, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const andConditions: Prisma.AbsenceWhereInput[] = [];
  if (params.rangeFilter?.kind === 'urgent') {
    andConditions.push({
      status: 'planned',
      OR: params.rangeFilter.cutoffsByType.map((c) => ({
        type: c.type,
        startDate: { lte: toAbsenceDate(c.maxStartDate) },
      })),
    });
  } else if (params.rangeFilter?.kind === 'window') {
    const todayDate = toAbsenceDate(params.rangeFilter.today);
    const horizonDate = toAbsenceDate(params.rangeFilter.horizon);
    andConditions.push({
      OR: [
        { status: 'planned', startDate: { lte: horizonDate } },
        { status: { not: 'planned' }, startDate: { gte: todayDate, lte: horizonDate } },
      ],
    });
  }
  if (params.after) {
    const afterStart = toAbsenceDate(params.after.startDate);
    andConditions.push({
      OR: [
        { startDate: { gt: afterStart } },
        { startDate: afterStart, id: { gt: params.after.id } },
      ],
    });
  }

  return {
    type: params.type ? params.type : { not: 'absenteeism' },
    ...(params.status ? { status: params.status } : {}),
    ...(effectiveUserIds ? { userId: { in: effectiveUserIds } } : {}),
    user: userWhere,
    ...(andConditions.length > 0 ? { AND: andConditions } : {}),
  };
}

/** Преобразует Prisma-строку отсутствия с пользователем в `AbsenceWithEmployeeRecord`. */
export function mapAbsenceWithEmployee(
  row: Parameters<typeof toAbsenceRecord>[0] & {
    user: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
      departmentId: string | null;
      department: { name: string } | null;
    };
  },
): AbsenceWithEmployeeRecord {
  return {
    ...toAbsenceRecord(row),
    employee: {
      id: row.user.id,
      displayName: row.user.displayName,
      avatarUrl: row.user.avatarUrl,
      departmentId: row.user.departmentId,
      departmentName: row.user.department?.name ?? null,
    },
  };
}

/** Группирует непрочитанные строки сотрудника по парам `(status, tier)` (≤ 4 батч-групп). */
export function groupSeenBuckets(
  rows: readonly Pick<AbsenceRecord, 'id' | 'type' | 'status' | 'startDate' | 'employeeSeenTier'>[],
  settings: Pick<AbsenceSettings, 'rules'>,
  today: string,
  computeTier: (
    row: Pick<AbsenceRecord, 'type' | 'status' | 'startDate'>,
    settings: Pick<AbsenceSettings, 'rules'>,
    today: string,
  ) => AbsenceSeenTier | null,
): { status: AbsenceStatus; tier: AbsenceSeenTier; ids: string[] }[] {
  const buckets = new Map<
    string,
    { status: AbsenceStatus; tier: AbsenceSeenTier; ids: string[] }
  >();
  for (const row of rows) {
    const tier = computeTier(row, settings, today);
    if (tier === null || row.employeeSeenTier === tier) continue;
    const key = `${row.status}:${tier}`;
    const group = buckets.get(key);
    if (group) group.ids.push(row.id);
    else buckets.set(key, { status: row.status, tier, ids: [row.id] });
  }
  return [...buckets.values()];
}

/** Находит оформленные трудовые отпуска, пересекающиеся с `planned`-больничным (ст. 171 ТК РБ). */
export function findOverlappingVacations(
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
