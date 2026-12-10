import { z } from 'zod';
import { creationSlots, typeAllowedInProjectType } from '@nodus/contracts';
import type {
  CreationForm,
  CreationScope,
  CustomFieldDefinition,
  ProcessCategory,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor, ProjectReader } from '../../../projects/ports/project-reader.port.js';

/**
 * Факты формы создания для проверки публикации (#432, Р4; #1390):
 * 1) пресеты «ответственный/соисполнители/наблюдатели» обязаны ссылаться на ЖИВЫХ
 *    сотрудников — иначе форма опубликуется с мёртвым значением и каждое создание
 *    будет падать 422;
 * 2) пресет «проект» обязан ссылаться на живой неархивный проект, видимый актёру
 *    публикации (без оракула секретных проектов), чей тип проекта разрешён в
 *    «Где создаётся» всех типов маршрута.
 */
export async function creationFactsOf(
  registry: CustomFieldRegistry,
  profiles: UserProfileReader,
  creation: CreationForm | null | undefined,
  tx: TransactionClient,
  opts: {
    category?: ProcessCategory;
    actor?: ProjectActor;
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
  const activeProjectIds = await activePresetProjectsOf(creation, opts, tx);
  return {
    definitions,
    ...(activeUserIds ? { activeUserIds } : {}),
    ...(activeProjectIds ? { activeProjectIds } : {}),
  };
}

/**
 * Проверяет пресет поля «Проект»: проект существует, не в архиве, виден актёру
 * публикации и допустим в `creationScope`. Для маршрута проекта (`category === 'project'`)
 * слот `project` запрещён, поэтому проверка БД не выполняется.
 */
async function activePresetProjectsOf(
  creation: CreationForm | null | undefined,
  opts: {
    category?: ProcessCategory;
    actor?: ProjectActor;
    projects?: ProjectReader;
    creationScopes?: readonly CreationScope[];
  },
  tx: TransactionClient,
): Promise<ReadonlySet<string> | undefined> {
  if (!opts.projects || opts.category === 'project') return undefined;
  const projectId = presetProjectIdOf(creation);
  if (!projectId) return undefined;
  // Fail-closed: без актёра видимость секретного проекта проверить нельзя.
  if (!opts.actor) return new Set();
  try {
    await opts.projects.assertTaskProjectVisible(opts.actor, projectId, tx);
  } catch (error) {
    if (!(error instanceof DomainException)) throw error;
    return new Set();
  }
  if (opts.creationScopes && opts.creationScopes.length > 0) {
    const projectType = await opts.projects.projectTypeOf(projectId, tx);
    // Модуль проектов выключен (`projectType === null`) — нейтральный пропуск (I10).
    if (
      projectType !== null &&
      !opts.creationScopes.every((scope) => typeAllowedInProjectType(scope, projectType.id))
    ) {
      return new Set();
    }
  }
  return new Set([projectId]);
}

/** Валидный UUID проекта из скрытого пресета поля `project` (если задан).
 *  Невалидная строка возвращает `null` до обращения к БД (`@db.Uuid`), а ошибку
 *  `creation_preset_invalid` штатно выставит `checkCreationForm`. */
export function presetProjectIdOf(creation: CreationForm | null | undefined): string | null {
  if (!creation) return null;
  for (const slot of creationSlots(creation)) {
    if (
      slot.key === 'project' &&
      typeof slot.preset === 'string' &&
      z.uuid().safeParse(slot.preset).success
    ) {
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
