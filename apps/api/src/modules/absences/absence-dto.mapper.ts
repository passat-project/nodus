import {
  canEditAbsence,
  canSeeAbsenceDetails,
  publicAbsenceType,
  type Absence,
  type UserRef,
} from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceRecord } from './absences.repository.js';

/** Сотрудники, чьи имена нужны DTO записей: заместители и авторы. */
export function absenceRefIds(records: readonly AbsenceRecord[]): string[] {
  const ids = new Set<string>();
  for (const record of records) {
    if (record.substituteId) ids.add(record.substituteId);
    if (record.createdById) ids.add(record.createdById);
  }
  return [...ids];
}

/**
 * Запись → DTO для зрителя: закрытая причина постороннему читается как
 * «Другое», комментарий и автор — только самому сотруднику и ведущим его
 * отсутствия; `canEdit` считает сервер (I8).
 */
export function toAbsenceDto(
  record: AbsenceRecord,
  scope: AbsenceScope,
  refs: ReadonlyMap<string, UserRef>,
): Absence {
  const details = canSeeAbsenceDetails(scope, record.userId);
  return {
    id: record.id,
    userId: record.userId,
    type: publicAbsenceType(record.type, details),
    status: record.status,
    startDate: record.startDate,
    startTime: record.startTime,
    endTime: record.endTime,
    endDate: record.endDate,
    comment: details ? record.comment : null,
    substitute: record.substituteId ? (refs.get(record.substituteId) ?? null) : null,
    createdBy: details && record.createdById ? (refs.get(record.createdById) ?? null) : null,
    canEdit: canEditAbsence(scope, record),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
