import {
  customFieldIdOfKey,
  type StepInputDescriptor,
  type StepPickOption,
  type TaskTemplate,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';

/** Исполнители по умолчанию с именами — `{id, name}` для окна шага. */
export async function resolveAssigneeNames(
  profiles: UserProfileReader,
  userIds: readonly string[],
  tx: TransactionClient,
): Promise<ReadonlyMap<string, StepPickOption['assignee']>> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return new Map();
  const refs = await profiles.findRefs(ids, tx);
  return new Map(refs.map((ref) => [ref.id, { id: ref.id, name: ref.displayName }] as const));
}

/** Дескриптор окна ручного ввода строки реестра для шага `add_registry_row` (`form: true`, #557). */
export async function buildRegistryFormDescriptor(
  registries: RegistryReader | undefined,
  step: Extract<WorkflowStep, { kind: 'add_registry_row' }>,
  projectId: string | null,
  tx: TransactionClient,
): Promise<StepInputDescriptor | null> {
  if (step.form !== true || !step.registryId || !step.id) return null;
  const meta = await registries?.findFormMeta?.(step.registryId, tx);
  if (!meta) return null;
  const lockedFieldIds = step.writes
    .map((w) => customFieldIdOfKey(w.field))
    .filter((id): id is string => id !== null);
  return {
    stepId: step.id,
    templateName: meta.name,
    picks: null,
    assignee: null,
    defaultAssignee: null,
    folder: false,
    projectId,
    pickPeople: false,
    rows: false,
    rowDefaults: null,
    form: null,
    registryForm: {
      registryId: meta.id,
      registryName: meta.name,
      form: meta.form,
      lockedFieldIds,
    },
  };
}

/** Вопрос исполнителя окну по правилу шаблона (#436): `ask` — правила нет,
 *  выбрать обязательно; `editable` — правило подставляет своего, нажавший
 *  может заменить; иначе окно исполнителя не спрашивает. */
export function assigneeAskOf(rule: TaskTemplate['assignee']): StepInputDescriptor['assignee'] {
  if (rule === null) return null;
  if (rule.kind === 'ask') return 'required';
  return rule.editable ? 'editable' : null;
}
