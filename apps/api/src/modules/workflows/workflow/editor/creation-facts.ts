import { creationSlots, typeAllowedInProjectType } from '@nodus/contracts';
import type { CreationForm, CreationScope, CustomFieldDefinition } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectReader } from '../../../projects/ports/project-reader.port.js';

/**
 * Факты формы создания для проверки публикации (#432, Р4; #1390):
 * 1) пресеты «ответственный/соисполнители/наблюдатели» обязаны ссылаться на ЖИВЫХ
 *    сотрудников — иначе форма опубликуется с мёртвым значением и каждое создание
 *    будет падать 422;
 * 2) пресет «проект» обязан ссылаться на живой неархивный проект, чей тип проекта
 *    разрешён в «Где создаётся» всех типов маршрута.
 */
export async function creationFactsOf(
  registry: CustomFieldRegistry,
  profiles: UserProfileReader,
  creation: CreationForm | null | undefined,
  tx: TransactionClient,
  opts: {
    projects?: ProjectReader;
    creationScopes?: readonly CreationScope[];
  } = {},
): Promise<{
  definitions: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[];
  activeUserIds?: ReadonlySet<string>;
  activeProjectIds?: ReadonlySet<string>;
}> {
  const definitions = await registry.definitions({}, tx);
  const userIds = presetUserIdsOf(creation);
  const activeUserIds =
    userIds.length > 0 ? new Set(await profiles.filterActiveUserIds(userIds, tx)) : undefined;
  const activeProjectIds = await activePresetProjectsOf(
    creation,
    opts.projects,
    opts.creationScopes,
    tx,
  );
  return {
    definitions,
    ...(activeUserIds ? { activeUserIds } : {}),
    ...(activeProjectIds ? { activeProjectIds } : {}),
  };
}

/** Проверяет пресет поля «Проект»: проект существует, не в архиве и допустим в `creationScope`. */
async function activePresetProjectsOf(
  creation: CreationForm | null | undefined,
  projects: ProjectReader | undefined,
  creationScopes: readonly CreationScope[] | undefined,
  tx: TransactionClient,
): Promise<ReadonlySet<string> | undefined> {
  if (!projects) return undefined;
  const projectId = presetProjectIdOf(creation);
  if (!projectId) return undefined;
  try {
    await projects.assertProjectAttachable(projectId, tx);
  } catch {
    return new Set();
  }
  if (creationScopes && creationScopes.length > 0) {
    const projectType = await projects.projectTypeOf(projectId, tx);
    // Модуль проектов выключен (`projectType === null`) — нейтральный пропуск (I10).
    if (
      projectType !== null &&
      !creationScopes.every((scope) => typeAllowedInProjectType(scope, projectType.id))
    ) {
      return new Set();
    }
  }
  return new Set([projectId]);
}

/** id проекта из скрытого пресета поля `project` (если задан). */
export function presetProjectIdOf(creation: CreationForm | null | undefined): string | null {
  if (!creation) return null;
  for (const slot of creationSlots(creation)) {
    if (slot.key === 'project' && typeof slot.preset === 'string' && slot.preset.length > 0) {
      return slot.preset;
    }
  }
  return null;
}

/** id сотрудников из пресетов формы (без повторов). */
export function presetUserIdsOf(creation: CreationForm | null | undefined): string[] {
  if (!creation) return [];
  const ids: string[] = [];
  for (const slot of creationSlots(creation)) {
    if (slot.preset === null) continue;
    if (slot.key === 'assignee' && typeof slot.preset === 'string') ids.push(slot.preset);
    if ((slot.key === 'coexecutors' || slot.key === 'observers') && Array.isArray(slot.preset)) {
      ids.push(...slot.preset);
    }
  }
  return [...new Set(ids)];
}
