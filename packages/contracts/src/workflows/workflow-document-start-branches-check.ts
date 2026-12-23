import { checkCreationForm } from './creation-form.js';
import { isPreOpenBranchCondition, START_BRANCH_LIMITS } from './start-branch.schemas.js';
import type { WorkflowCheckOptions } from './workflow-document-check.js';
import type {
  WorkflowDraftDocument,
  WorkflowDraftStage,
  WorkflowProblem,
} from './workflow-document.schemas.js';

/**
 * Проверка условных веток старта маршрута (`doc.startBranches`, #1808 Р5):
 * вынесена в отдельный модуль ради I5 (лимит строк `workflow-document-check.ts`).
 * Работает одинаково в редакторе (живые подсказки) и на сервере (публикация).
 */
export function checkStartBranches(
  doc: WorkflowDraftDocument,
  byId: ReadonlyMap<string, WorkflowDraftStage>,
  opts: WorkflowCheckOptions,
): WorkflowProblem[] {
  const branches = doc.startBranches ?? [];
  if (branches.length === 0) return [];
  const problems: WorkflowProblem[] = [];

  // Ветки старта разрешены только для задач (`category === 'task'`).
  if (opts.category && opts.category !== 'task') {
    problems.push({ code: 'start_branch_not_allowed_in_category', severity: 'error' });
    return problems;
  }

  if (branches.length > START_BRANCH_LIMITS.maxBranches) {
    problems.push({ code: 'too_many_start_branches', severity: 'error' });
  }

  const seenNames = new Set<string>();
  const fields = opts.customFields;

  for (const branch of branches) {
    const trimmed = branch.name.trim();
    if (trimmed.length === 0) {
      problems.push({ code: 'empty_name', severity: 'error', branchId: branch.id });
    } else {
      const normalized = trimmed.toLowerCase();
      if (seenNames.has(normalized)) {
        problems.push({
          code: 'duplicate_start_branch_name',
          severity: 'error',
          branchId: branch.id,
        });
      }
      seenNames.add(normalized);
    }

    if (!byId.has(branch.toStageId)) {
      problems.push({
        code: 'start_branch_target_missing',
        severity: 'error',
        branchId: branch.id,
      });
    }

    if (branch.formMode === 'custom') {
      if (!isPreOpenBranchCondition(branch.condition)) {
        problems.push({
          code: 'start_branch_custom_form_uses_self',
          severity: 'error',
          branchId: branch.id,
        });
      }
      if (!branch.form) {
        problems.push({
          code: 'start_branch_form_missing',
          severity: 'error',
          branchId: branch.id,
        });
      } else if (fields) {
        // Полная грамматика формы создания применяется и к варианту ветки (Р5).
        const formProblems = checkCreationForm(branch.form, {
          category: 'task',
          customFields: {
            active: fields.active,
            inType: fields.inType ?? new Set(fields.active),
          },
          definitions: opts.definitions,
          projectsAvailable: opts.projectsAvailable,
          activeUserIds: opts.activeUserIds,
          activeProjectIds: opts.activeProjectIds,
        });
        for (const problem of formProblems) {
          problems.push({ ...problem, branchId: branch.id });
        }
      }
    }
  }

  return problems;
}
