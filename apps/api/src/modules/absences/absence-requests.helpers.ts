import {
  absenceOverlapDays,
  planVacationAdjust,
  shiftAbsenceDate,
  type AbsenceRequestsRange,
  type AbsenceRequestsTab,
  type AbsenceUrgencyInfo,
  type OverlappingVacationRef,
} from '@nodus/contracts';

import type { AbsenceRecord } from './absences.repository.js';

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
