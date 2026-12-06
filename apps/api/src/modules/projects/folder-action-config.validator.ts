import { ErrorCode, customFieldIdOfKey, type FolderActionDef } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';

/**
 * Строгая allowlist-проверка конфигурации действий типа папки (#865, ADR-0042):
 * на папке разрешены только:
 * - `create_tasks` с `place.kind === 'same_folder'` (новые задачи в этой папке);
 * - `set_fields` только для самой папки (`target.subject.kind === 'self'`) и
 *   только для пользовательских атрибутов (`cf.*`);
 * - `add_registry_row` (новая строка реестра, привязанная к проекту и папке).
 * Любые иные шаги (`for_each`, `set_participants`, `transition`, `notify`,
 * `post_message`, `link_records`, системные поля задач/писем) отклоняются (422).
 */
export function assertFolderActionsValid(actions: readonly FolderActionDef[]): void {
  const problems: { actionId: string; stepIndex: number; reason: string }[] = [];

  for (const action of actions) {
    action.rules.steps.forEach((step, stepIndex) => {
      switch (step.kind) {
        case 'create_tasks':
          if (step.place.kind !== 'same_folder') {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: `create_tasks_place_${step.place.kind}_unsupported`,
            });
          }
          return;
        case 'set_fields':
          if (step.target.subject.kind !== 'self') {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: 'set_fields_non_self_target_unsupported',
            });
            return;
          }
          if (step.writes.some((write) => customFieldIdOfKey(write.field) === null)) {
            problems.push({
              actionId: action.id,
              stepIndex,
              reason: 'folder_system_field_write_unsupported',
            });
          }
          return;
        case 'add_registry_row':
          return;
        default:
          problems.push({
            actionId: action.id,
            stepIndex,
            reason: `${step.kind}_unsupported`,
          });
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
