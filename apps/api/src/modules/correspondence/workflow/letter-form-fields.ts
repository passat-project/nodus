import type { TransitionFormInput } from '@nodus/contracts';

import { companyDate } from '../../../core/time/company-time.js';
import type { WorkflowFormApplied } from '../../../core/ports/workflow-entity.port.js';
import type { LetterResolutionChange } from '../letters/letter-resolution.writer.js';

/**
 * Раздел «Поля» окна письма (#463): задачные ключи, которые окно письма не
 * применяет, отображение ввода в изменение реквизитов резолюции и дифф для
 * журнала перехода (#380). Чистые функции — адаптер остаётся в пределах
 * файла (одна ответственность «адаптер маршрута»).
 */

/** Поля задачи: окно письма их не применяет (своя грамматика, #463). */
export const TASK_FIELDS = ['description', 'assigneeId', 'plannedMinutes'] as const;

const isoOf = (value: Date | null): string | null =>
  value ? value.toISOString().slice(0, 10) : null;

/** Срок письма в окне — ISO-момент, колонка — дата дня компании (#463). */
export function deadlineDay(deadline: string | null | undefined): string | null | undefined {
  if (deadline === undefined) return undefined;
  return deadline === null ? null : companyDate(new Date(deadline));
}

/** Ввод раздела «Поля» → изменение реквизитов резолюции (#463). */
export function resolutionChangeOf(
  fields: TransitionFormInput['fields'] | undefined,
): LetterResolutionChange {
  const change: LetterResolutionChange = {};
  if (!fields) return change;
  if (fields.resolution !== undefined) change.resolution = fields.resolution;
  if (fields.executorId !== undefined) change.executorId = fields.executorId;
  if (fields.projectId !== undefined) change.projectId = fields.projectId;
  if (fields.observerIds !== undefined) change.observerIds = fields.observerIds;
  if (fields.readerIds !== undefined) change.readerIds = fields.readerIds;
  if (fields.addresseeId !== undefined) change.addresseeId = fields.addresseeId;
  if (fields.deadline !== undefined) change.deadline = fields.deadline;
  return change;
}

/** Дифф состава участников роли для журнала перехода (#380). */
export function participantDiff(
  fields: WorkflowFormApplied['fields'],
  key: string,
  current: readonly string[],
  next: readonly string[] | undefined,
): void {
  if (next === undefined) return;
  const currentSet = new Set(current);
  const nextSet = new Set(next);
  const changed =
    current.some((userId) => !nextSet.has(userId)) ||
    next.some((userId) => !currentSet.has(userId));
  if (!changed) return;
  fields[key] = { from: current, to: next };
}

/** Дифф скалярного поля окна: только реальные изменения (undefined — не трогаем). */
export function scalarDiff(
  fields: WorkflowFormApplied['fields'],
  key: string,
  from: unknown,
  to: unknown,
): void {
  if (to === undefined || to === from) return;
  fields[key] = { from, to };
}

/** Дифф срока письма: в журнал — день компании (колонка — дата). */
export function deadlineDiff(
  fields: WorkflowFormApplied['fields'],
  responseDeadline: Date | null,
  deadline: string | null | undefined,
): void {
  scalarDiff(fields, 'deadline', isoOf(responseDeadline), deadlineDay(deadline));
}
