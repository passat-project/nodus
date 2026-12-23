import { z } from 'zod';

import { formulaNodeSchema, type FormulaNode } from '../custom-fields/formula.js';
import { creationFormSchema, effectiveCreationForm, type CreationForm } from './creation-form.js';
import { docIdSchema } from './workflow-primitives.schemas.js';

/**
 * Условные ветки старта маршрута и варианты формы создания (#1808, ADR-0037 п.4–5):
 * упорядоченный список веток поверх базовой ветки «По умолчанию» (`isInitial` + `creation`).
 * Оценка идёт по принципу `match_first` (первая сработавшая ветка определяет статус
 * и/или форму); если ни одна ветка не сработала — действует базовый маршрут.
 */

/** Лимиты условных веток старта одного маршрута (#1808 Р5). */
export const START_BRANCH_LIMITS = {
  maxBranches: 10,
  name: 40,
} as const;

/** Режим формы создания для ветки старта: общая (базовая) или отдельная своя. */
export const startBranchFormModeSchema = z.enum(['shared', 'custom']);
export type StartBranchFormMode = z.infer<typeof startBranchFormModeSchema>;

/** Ветка старта в черновике редактора: допускает пустое имя и временные `new:*` ID. */
export const workflowStartBranchDraftSchema = z
  .object({
    id: docIdSchema,
    name: z.string().max(START_BRANCH_LIMITS.name),
    toStageId: docIdSchema,
    condition: formulaNodeSchema,
    formMode: startBranchFormModeSchema,
    form: creationFormSchema.nullable().optional(),
  })
  .strict();
export type WorkflowStartBranchDraft = z.infer<typeof workflowStartBranchDraftSchema>;

/** Ветка старта на границе публикации (`WorkflowDocument`): имя обязательно, `new:*` разрешены до резолва. */
export const workflowStartBranchDocSchema = workflowStartBranchDraftSchema.extend({
  name: z.string().trim().min(1).max(START_BRANCH_LIMITS.name),
});
export type WorkflowStartBranchDoc = z.infer<typeof workflowStartBranchDocSchema>;

/** Опубликованная ветка старта в DTO типа процесса (`ProcessType`): все ID — UUID. */
export const workflowStartBranchSchema = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(START_BRANCH_LIMITS.name),
    toStageId: z.uuid(),
    condition: formulaNodeSchema,
    formMode: startBranchFormModeSchema,
    form: creationFormSchema.nullable().optional(),
  })
  .strict();
export type WorkflowStartBranch = z.infer<typeof workflowStartBranchSchema>;

/** `POST /api/v1/workflows/types/:id/resolve-creation` — контекст открытия окна создания. */
export const resolveCreationBodySchema = z
  .object({
    projectId: z.uuid().optional(),
    nodeId: z.uuid().optional(),
    parentId: z.uuid().optional(),
  })
  .strict();
export type ResolveCreationBody = z.infer<typeof resolveCreationBodySchema>;

/** Ответ `resolve-creation`: выбранная pre-open ветка (или `null` — по умолчанию) и эффективная форма. */
export const resolveCreationResponseSchema = z
  .object({
    branchId: z.uuid().nullable(),
    branchName: z.string().nullable(),
    targetStageId: z.uuid(),
    form: creationFormSchema,
  })
  .strict();
export type ResolveCreationResponse = z.infer<typeof resolveCreationResponseSchema>;

/**
 * Проверяет, может ли условие ветки старта вычислиться ДО открытия окна создания
 * (`pre-open`, #1808 Р5): `true`, если формула не зависит от полей самой ещё не
 * заполненной задачи (`self`, `ref_field`, `related`, `folder_chain`, `record_user`
 * с ролью, отличной от `creator`). Допустимы `current_user`, `record_user(creator)`,
 * `project`, `folder_nearest`, `parent_task`, `company` и `registry_lookup` без `self`.
 */
export function isPreOpenBranchCondition(ast: FormulaNode): boolean {
  switch (ast.kind) {
    case 'literal':
      return true;
    case 'field':
    case 'system': {
      const { source } = ast;
      if (
        source.kind === 'self' ||
        source.kind === 'ref_field' ||
        source.kind === 'related' ||
        source.kind === 'folder_chain'
      ) {
        return false;
      }
      if (source.kind === 'record_user' && source.role !== 'creator') {
        return false;
      }
      return true;
    }
    case 'op':
    case 'call':
      return ast.args.every(isPreOpenBranchCondition);
    case 'aggregate':
      return false;
    case 'registry_lookup':
      return isPreOpenBranchCondition(ast.lookup);
  }
}

/**
 * Эффективная форма создания для конкретной задачи с учётом ветки её рождения
 * (`tasks.creation_branch_id`, #1808 Р6): если ветка найдена в типе и имеет
 * собственную форму (`formMode === 'custom'`), возвращает её; при удалении ветки
 * или её отсутствии толерантно откатывается к основной форме типа.
 */
export function effectiveTaskCreationForm(
  type: {
    creationForm?: CreationForm | null;
    category: 'task' | 'letter' | 'project';
    startBranches?: readonly WorkflowStartBranch[] | null;
  },
  creationBranchId?: string | null,
): CreationForm {
  if (creationBranchId && type.startBranches && type.startBranches.length > 0) {
    const branch = type.startBranches.find((item) => item.id === creationBranchId);
    if (branch && branch.formMode === 'custom' && branch.form) {
      return branch.form;
    }
  }
  return effectiveCreationForm(type.creationForm, type.category);
}
