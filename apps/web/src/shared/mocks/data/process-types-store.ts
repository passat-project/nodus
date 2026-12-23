import type { CreationForm, ProcessType, WorkflowStartBranch } from '@nodus/contracts';
import {
  effectiveCreationForm,
  effectiveTaskCreationForm,
  isCreationSlot,
  workflowStartBranchSchema,
} from '@nodus/contracts';
import { z } from 'zod';

import { demoProcessTypes } from './workflows.js';
import { mockWorkflows } from './workflows-store.js';

/** Состояние мок-библиотеки типов процессов (#378, #432, #1808): изменяемая копия
 *  демо-типов, эффективная форма создания, ветки старта и привязка `taskId → creationBranchId`.
 *  Без актёра — DTO под зрителя собирает `process-types-dto.ts` (разрыв цикла данных и прав). */

export type DemoProcessType = Omit<ProcessType, 'viewer' | 'creationForm' | 'startBranches'>;

export const mockTypes: DemoProcessType[] = structuredClone(demoProcessTypes);

/** Ветка старта, по которой родилась каждая задача в моке (`taskId → branchId | null`, #1808 Р6). */
export const taskCreationBranches = new Map<string, string | null>();

let mockSeq = 100;
export const nextId = () => `40000000-0000-4000-8000-${String((mockSeq += 1)).padStart(12, '0')}`;

/** Эффективная базовая форма создания типа: опубликованная или по умолчанию (Р2). */
export function creationFormOf(type: DemoProcessType): CreationForm {
  return effectiveCreationForm(
    mockWorkflows.get(type.workflowId)?.document.creation,
    type.category,
  );
}

/** Опубликованные ветки старта маршрута (только для задач, #1808 Р5). */
export function startBranchesOf(type: DemoProcessType): WorkflowStartBranch[] {
  if (type.category !== 'task') return [];
  const raw = mockWorkflows.get(type.workflowId)?.document.startBranches;
  const parsed = z.array(workflowStartBranchSchema).safeParse(raw ?? []);
  return parsed.success ? parsed.data : [];
}

/** Эффективная форма создания для конкретной задачи с учётом ветки её рождения (#1808 Р6). */
export function effectiveTaskFormOf(type: DemoProcessType, taskId?: string | null): CreationForm {
  const branchId = taskId ? (taskCreationBranches.get(taskId) ?? null) : null;
  return effectiveTaskCreationForm(
    {
      creationForm: creationFormOf(type),
      category: type.category,
      startBranches: startBranchesOf(type),
    },
    branchId,
  );
}

/** Маскировка скрытых пресетов формы для читателей без `workflow.manage` (зеркало API, I8). */
export function maskMockCreationForm(form: CreationForm): CreationForm {
  return {
    ...form,
    fields: form.fields.map((slot) =>
      !isCreationSlot(slot) || slot.preset === null ? slot : { ...slot, preset: '' },
    ),
  };
}
