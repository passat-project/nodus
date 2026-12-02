import {
  ErrorCode,
  checkAbsencePeriod,
  checkAbsenceTime,
  type AbsencePeriodIssue,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import type { AbsencePatch, AbsenceRecord } from './absences.repository.js';

const PATCH_KEYS = [
  'type',
  'status',
  'startDate',
  'endDate',
  'startTime',
  'endTime',
  'comment',
  'substituteId',
] as const;

/** Нарушение уникального индекса (второй открытый период) — Prisma P2002. */
export const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';

/** Ошибка недействительного или совпадающего сотрудника/заместителя. */
export const employeeInvalid = (
  field: 'userId' | 'substituteId',
  reason: string,
): DomainException =>
  new DomainException(ErrorCode.ABSENCE_EMPLOYEE_INVALID, 'Employee is not eligible', {
    field,
    reason,
  });

/** Ошибка недоступной для текущего актора причины отсутствия. */
export const typeNotAllowed = (type: string): DomainException =>
  new DomainException(
    ErrorCode.ABSENCE_TYPE_NOT_ALLOWED,
    'Absence type is not allowed for this actor',
    { type },
  );

/** Ошибка некорректного периода или частичного времени. */
export const periodInvalid = (reason: AbsencePeriodIssue): DomainException =>
  new DomainException(ErrorCode.ABSENCE_PERIOD_INVALID, 'Absence period is invalid', { reason });

/** Пустой комментарий хранится как отсутствие комментария. */
export const normalizeComment = (comment: string | null | undefined): string | null =>
  comment ? comment : null;

/** Правка комментария: пустая строка стирает его, отсутствие поля — не трогает. */
function normalizeCommentPatch(comment: string | null | undefined): string | null | undefined {
  return comment === undefined ? undefined : normalizeComment(comment);
}

/** Собрать только реально изменившиеся поля относительно текущей записи. */
export function diffAbsencePatch(current: AbsenceRecord, dto: UpdateAbsenceBody): AbsencePatch {
  const patch: AbsencePatch = {};
  const input: AbsencePatch = { ...dto, comment: normalizeCommentPatch(dto.comment) };
  for (const key of PATCH_KEYS) {
    if (input[key] !== undefined && input[key] !== current[key]) {
      Object.assign(patch, { [key]: input[key] });
    }
  }
  return patch;
}

/** Проверить форму периода и частичного времени по единым правилам контрактов. */
export function assertPeriodAndTime(
  period: Pick<
    AbsenceRecord,
    'type' | 'status' | 'startDate' | 'endDate' | 'startTime' | 'endTime'
  >,
): void {
  const issue = checkAbsencePeriod(period);
  if (issue) throw periodInvalid(issue);
  const timeIssue = checkAbsenceTime(period);
  if (timeIssue) throw periodInvalid(timeIssue);
}
