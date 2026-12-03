import { ErrorCode, type StepFailureReason } from '@nodus/contracts';

import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';

/** Запись-заготовка для причины отказа (видимость считается по id). */
export const EMPTY_RECORD: ConditionRecordData = {
  kind: 'task',
  id: '',
  name: '',
  typeId: null,
  stageId: null,
  values: {},
  projectId: null,
  parentId: null,
  nodeId: null,
};

export function entry(path: string, kind: string, records: readonly ConditionRecordData[]) {
  return {
    step: path,
    kind,
    skipped: false,
    records: records.map((record) => ({ kind: record.kind, id: record.id })),
  };
}

export function reasonOf(error: DomainException, fallback: StepFailureReason): StepFailureReason {
  if (error.details?.['reason'] === 'too_many_records') return 'too_many_records';
  switch (error.code) {
    case ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED:
      return 'no_transition';
    case ErrorCode.WORKFLOW_TRANSITION_BLOCKED:
      return 'blocked';
    case ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID:
      return 'window_incomplete';
    case ErrorCode.VALIDATION_FAILED:
    case ErrorCode.FORMULA_CELL_LOCKED:
      return 'field_invalid';
    default:
      return fallback;
  }
}

/** Текст причины цели: подписи непройденных проверок кнопки, иначе сообщение. */
export function detailOf(error: DomainException): string {
  const reasons = (error.details?.['reasons'] ?? error.details?.['blockedBy']) as
    { title?: string; kind?: string }[] | undefined;
  const titles = (reasons ?? []).map((reason) => reason.title).filter(Boolean);
  return (titles.length > 0 ? titles.join('; ') : error.message).slice(0, 300);
}
