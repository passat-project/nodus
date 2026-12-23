import type { CustomFieldValues, TransitionFormInput } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { companyDate } from '../../../core/time/company-time.js';
import type {
  WorkflowActor,
  WorkflowFormApplied,
  WorkflowGateFacts,
} from '../../../core/ports/workflow-entity.port.js';
import type { NumberTarget } from '../../custom-fields/ports/number-host.port.js';
import type { ProjectReader } from '../../projects/ports/project-reader.port.js';
import type { LetterDetailRow } from '../letters/letter-row.js';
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

/** Факты письма для проверки гейтов движка «Процессы» (#55, #463). */
export function letterGateFactsOf(
  letter: LetterDetailRow,
  participants: readonly { userId: string; role: string }[],
  activeCustomFieldIds: readonly string[],
): WorkflowGateFacts {
  return {
    stageId: letter.stageId,
    acceptRequired: false,
    creatorIsAssignee: false,
    openSubtasks: 0,
    reviewSubtasks: 0,
    checklistDone: 0,
    checklistTotal: 0,
    spentMinutes: 0,
    description: '',
    deadline: letter.responseDeadline,
    assigneeId: null,
    plannedMinutes: null,
    hasResult: false,
    resultFileCount: 0,
    customFields: (letter.customFields ?? {}) as CustomFieldValues,
    activeCustomFieldIds: new Set(activeCustomFieldIds),
    filledFields: {
      resolution: Boolean(letter.resolution),
      executor: Boolean(letter.executorId),
      project: Boolean(letter.projectId),
      readers: participants.some((participant) => participant.role === 'reader'),
      addressee: Boolean(letter.addresseeId),
    },
  };
}

/** Записывает в журнал перехода дифф всех изменённых полей резолюции. */
export function recordResolutionDiff(
  formFields: WorkflowFormApplied['fields'],
  fresh: LetterDetailRow,
  beforeParticipants: readonly { userId: string; role: string }[],
  change: LetterResolutionChange,
): void {
  const currentOf = (role: string): string[] =>
    beforeParticipants.filter((p) => p.role === role).map((p) => p.userId);
  participantDiff(formFields, 'observerIds', currentOf('observer'), change.observerIds);
  participantDiff(formFields, 'readerIds', currentOf('reader'), change.readerIds);
  scalarDiff(formFields, 'resolution', fresh.resolution, change.resolution);
  scalarDiff(formFields, 'executorId', fresh.executorId, change.executorId);
  scalarDiff(formFields, 'addresseeId', fresh.addresseeId, change.addresseeId);
  scalarDiff(formFields, 'projectId', fresh.projectId, change.projectId);
  deadlineDiff(formFields, fresh.responseDeadline, change.deadline);
}

/** Собирает цель нумерации (`NumberTarget`) для письма с учётом видимости
 *  секретного проекта актору (#630, W6-22). */
export async function resolveLetterNumberTarget(
  projects: ProjectReader,
  letter: LetterDetailRow,
  tx: TransactionClient,
  actor?: WorkflowActor,
): Promise<NumberTarget> {
  const contexts = letter.projectId
    ? await projects.numberContext([letter.projectId], [], tx)
    : { projects: [] };
  let project = contexts.projects[0];
  if (project && actor && typeof projects.viewScopeFor === 'function') {
    const scope = await projects.viewScopeFor(actor, tx);
    if (scope.hiddenProjectIds.includes(project.id)) {
      project = { ...project, values: {} };
    }
  }
  return buildLetterNumberTarget(letter, project);
}

/** Собирает цель нумерации (`NumberTarget`) для письма и его проекта (#630). */
export function buildLetterNumberTarget(
  letter: LetterDetailRow,
  project:
    | { id: string; portfolioId: string | null; typeId: string; values: Record<string, unknown> }
    | undefined,
): NumberTarget {
  return {
    host: 'letter',
    typeId: letter.typeId,
    folders: [],
    projectId: project?.id ?? null,
    portfolioId: project?.portfolioId ?? null,
    projectTypeId: project?.typeId ?? null,
    parentTaskId: null,
    sources: {
      self: (letter.customFields ?? {}) as Record<string, unknown>,
      project: project?.values ?? null,
    },
  };
}
