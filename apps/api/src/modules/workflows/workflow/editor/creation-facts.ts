import { z } from 'zod';
import { creationSlots, typeAllowedInProjectType } from '@nodus/contracts';
import type {
  CreationForm,
  CreationScope,
  CustomFieldDefinition,
  ProcessCategory,
  WorkflowStartBranchDraft,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { CustomFieldRegistry } from '../../../custom-fields/ports/custom-field-registry.port.js';
import type { ProjectActor, ProjectReader } from '../../../projects/ports/project-reader.port.js';

/**
 * Факты формы создания (основной и вариантов веток старта, #432/#1390/#1808):
 * 1) пресеты «ответственный/соисполнители/наблюдатели» обязаны ссылаться на ЖИВЫХ
 *    сотрудников — иначе форма опубликуется с мёртвым значением и каждое создание
 *    будет падать 422;
 * 2) пресеты «проект» обязаны ссылаться на живые неархивные проекты, видимые актёру
 *    публикации (без оракула секретных проектов), чьи типы разрешены в `creationScope`.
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
    /** Варианты формы на ветках старта (#1808 Р5): проверяем пресеты всех custom-форм. */
    startBranches?: readonly WorkflowStartBranchDraft[];
  } = {},
): Promise<{
  definitions: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[];
  activeUserIds?: ReadonlySet<string>;
  activeProjectIds?: ReadonlySet<string>;
}> {
  const definitions = await registry.definitions({}, tx);
  const forms: CreationForm[] = [
    ...(creation ? [creation] : []),
    ...(opts.startBranches ?? []).flatMap((branch) =>
      branch.formMode === 'custom' && branch.form ? [branch.form] : [],
    ),
  ];
  const userIds = [...new Set(forms.flatMap((form) => presetUserIdsOf(form)))];
  const activeUserIds =
    userIds.length > 0 ? new Set(await profiles.filterActiveUserIds(userIds, tx)) : undefined;
  const activeProjectIds = await activePresetProjectsOf(forms, opts, tx);
  return {
    definitions,
    ...(activeUserIds ? { activeUserIds } : {}),
    ...(activeProjectIds ? { activeProjectIds } : {}),
  };
}

/**
 * Проверяет все пресеты поля «Проект» по основной форме и вариантам веток старта:
 * каждый проект существует, не в архиве, виден актёру публикации и допустим в `creationScope`.
 */
async function activePresetProjectsOf(
  forms: readonly CreationForm[],
  opts: {
    category?: ProcessCategory;
    actor?: ProjectActor;
    projects?: ProjectReader;
    creationScopes?: readonly CreationScope[];
  },
  tx: TransactionClient,
): Promise<ReadonlySet<string> | undefined> {
  if (!opts.projects || opts.category === 'project') return undefined;
  const projectIds = [
    ...new Set(
      forms.map((form) => presetProjectIdOf(form)).filter((id): id is string => id !== null),
    ),
  ];
  if (projectIds.length === 0) return undefined;
  // Fail-closed: без актёра видимость секретного проекта проверить нельзя.
  if (!opts.actor) return new Set();
  const valid = new Set<string>();
  for (const projectId of projectIds) {
    try {
      await opts.projects.assertTaskProjectVisible(opts.actor, projectId, tx);
    } catch (error) {
      if (!(error instanceof DomainException)) throw error;
      continue;
    }
    if (opts.creationScopes && opts.creationScopes.length > 0) {
      const projectType = await opts.projects.projectTypeOf(projectId, tx);
      if (
        projectType !== null &&
        !opts.creationScopes.every((scope) => typeAllowedInProjectType(scope, projectType.id))
      ) {
        continue;
      }
    }
    valid.add(projectId);
  }
  return valid;
}

/** Валидный UUID проекта из скрытого пресета поля `project` (если задан). */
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
