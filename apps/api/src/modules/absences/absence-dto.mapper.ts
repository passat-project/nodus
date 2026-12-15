import {
  canApproveAbsence,
  canEditAbsence,
  canSeeAbsenceDetails,
  publicAbsenceType,
  type Absence,
  type UserRef,
} from '@nodus/contracts';

import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceRecord } from './absences.repository.js';

/** Сотрудники, чьи имена нужны DTO записей: заместители, авторы и согласующие. */
export function absenceRefIds(records: readonly AbsenceRecord[]): string[] {
  const ids = new Set<string>();
  for (const record of records) {
    if (record.substituteId) ids.add(record.substituteId);
    if (record.createdById) ids.add(record.createdById);
    if (record.decidedById) ids.add(record.decidedById);
  }
  return [...ids];
}

/**
 * Запись → DTO для зрителя (#1097, #1485): закрытая причина постороннему читается
 * как «Другое», комментарий, автор и детали решения — только самому сотруднику и
 * ведущим его отсутствия; `canEdit` и `canApprove` считает сервер (I8).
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
    decisionComment: details ? record.decisionComment : null,
    decidedBy: details && record.decidedById ? (refs.get(record.decidedById) ?? null) : null,
    decidedAt: details && record.decidedAt ? record.decidedAt.toISOString() : null,
    canEdit: canEditAbsence(scope, record),
    canApprove: record.status === 'planned' && canApproveAbsence(scope, record.userId),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
