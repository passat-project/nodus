import type { WorkflowAction } from '@nodus/contracts';

/**
 * Действие «создать поручение» (#463): действие письма, шаг которого
 * создаёт одну задачу с формой создания в окне. Такие действия живут не в
 * баре кнопок, а строкой «+ Поручение» блока «Поручения» — быстрый ввод
 * (название, исполнитель, срок) и «Полная форма» тем же окном действия.
 * Признак — настройка (шаг с формой), а не имя кнопки.
 */
export function assignmentStepOf(action: WorkflowAction): string | null {
  return action.stepInputs?.find((input) => input.form !== null)?.stepId ?? null;
}

export function isAssignmentAction(action: WorkflowAction): boolean {
  return assignmentStepOf(action) !== null;
}
