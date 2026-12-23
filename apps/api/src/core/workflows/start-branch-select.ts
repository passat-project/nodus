import type { WorkflowStartBranch } from '@nodus/contracts';

/** Нулевой UUID синтетического хоста ещё не созданной записи (#1808 Р7/Р8). */
export const NIL_SYNTHETIC_HOST_ID = '00000000-0000-0000-0000-000000000000';

/** Минимальный результат вычисления одного условия ветки (совместим с `FormulaComputation`). */
export interface BranchConditionOutcome {
  value: unknown;
  error: { code: string; message?: string } | null;
}

/** Логгер предупреждений без ПДн при ошибке вычисления условия ветки старта. */
export interface BranchWarnLogger {
  warn(obj: Record<string, unknown>, msg: string): void;
}

/**
 * Выбор первой сработавшей ветки старта по принципу `match_first` (#1808 Р5/Р7/Р8).
 * Ошибка вычисления одной ветки (удалённый атрибут, пустая ссылка, лимит) не блокирует
 * создание задачи: пишем структурный `warn` (только `workflowId`, `branchId`, `errorCode` —
 * без ПДн) и переходим к следующей ветке или базовому маршруту «По умолчанию».
 */
export function selectMatchingStartBranch(
  branches: readonly WorkflowStartBranch[],
  outcomes: readonly BranchConditionOutcome[],
  meta: { workflowId: string; logger?: BranchWarnLogger },
): WorkflowStartBranch | null {
  for (let i = 0; i < branches.length; i += 1) {
    const branch = branches[i]!;
    const outcome = outcomes[i];
    if (!outcome) continue;
    if (outcome.error) {
      meta.logger?.warn(
        {
          workflowId: meta.workflowId,
          branchId: branch.id,
          errorCode: outcome.error.code,
        },
        'Start branch condition evaluation failed; skipping branch',
      );
      continue;
    }
    if (outcome.value === true) {
      return branch;
    }
  }
  return null;
}
