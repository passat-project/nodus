import { ErrorCode, type FolderActionDef } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';

/**
 * Проверка конфигурации действий типа папки при сохранении (#865, ADR-0042):
 * шаги каталога общие с задачами/письмами, но часть вариантов на папке не
 * имеют смысла (нет подзадач/связей задач, срока/приоритета у самой папки и
 * карточки-чата для `notify`/`post_message`). Ошибочную настройку отклоняем
 * сразу при сохранении, а не в рантайме у пользователя (422).
 */
export function assertFolderActionsValid(actions: readonly FolderActionDef[]): void {
  const problems: { actionId: string; stepIndex: number; reason: string }[] = [];

  for (const action of actions) {
    action.rules.steps.forEach((step, stepIndex) => {
      if (step.kind === 'link_records') {
        problems.push({ actionId: action.id, stepIndex, reason: 'link_records_unsupported' });
        return;
      }
      if (step.kind === 'notify' || step.kind === 'post_message') {
        problems.push({ actionId: action.id, stepIndex, reason: `${step.kind}_unsupported` });
        return;
      }
      if (step.kind === 'transition') {
        problems.push({ actionId: action.id, stepIndex, reason: 'transition_unsupported' });
        return;
      }
      if (
        step.kind === 'create_tasks' &&
        (step.place.kind === 'subtask' || step.place.kind === 'related')
      ) {
        problems.push({
          actionId: action.id,
          stepIndex,
          reason: `create_tasks_place_${step.place.kind}_unsupported`,
        });
        return;
      }
      if (step.kind === 'set_fields') {
        const hasForbiddenSelfField = step.writes.some(
          (write) => write.field === 'deadline' || write.field === 'priority',
        );
        if (hasForbiddenSelfField) {
          problems.push({
            actionId: action.id,
            stepIndex,
            reason: 'folder_deadline_priority_unsupported',
          });
        }
      }
    });
  }

  if (problems.length > 0) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Folder action configuration contains unsupported steps',
      { problems },
      422,
    );
  }
}
