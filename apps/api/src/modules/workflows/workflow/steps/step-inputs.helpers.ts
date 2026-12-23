import {
  customFieldIdOfKey,
  effectiveCreationForm,
  Permission,
  type StepInputDescriptor,
  type StepPickOption,
  type StepTaskInput,
  type TaskTemplate,
  type WorkflowStep,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type {
  ProjectSchemeButtonsPort,
  SchemeButtonTrigger,
} from '../../../../core/ports/project-scheme-buttons.port.js';
import type { UserProfileReader } from '../../../../core/ports/user-profile.port.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { ConditionRecordData } from '../../../custom-fields/ports/condition-records.port.js';
import type { RegistryReader } from '../../../registries/ports/registry-reader.port.js';
import type { ProcessCatalogReader } from '../../ports/process-catalog-reader.port.js';
import { maskCreationForm } from '../../types/process-type.mapper.js';
import type { ResolveCreationService } from '../../types/resolve-creation.service.js';
import type { StepRunner } from './step-runner.service.js';
import { runnerTemplateValues } from './step-template-values.js';

/** Загружает дополнительные `StepInputDescriptor[]` связей «по кнопке» схемы проекта (#38 п.8). */
export async function schemeButtonInputsFor(
  port: ProjectSchemeButtonsPort | null,
  tx: TransactionClient,
  entity: { kind: 'task' | 'letter' | 'project'; id: string },
  buttonKind: 'transition' | 'action',
  buttonId: string,
  actor: { id: string; permissions: readonly string[] },
): Promise<StepInputDescriptor[]> {
  if (!port || (entity.kind !== 'task' && entity.kind !== 'project')) return [];
  const trigger: SchemeButtonTrigger =
    entity.kind === 'task'
      ? buttonKind === 'transition'
        ? { kind: 'task_transition', taskId: entity.id, transitionId: buttonId }
        : { kind: 'task_action', taskId: entity.id, actionId: buttonId }
      : buttonKind === 'transition'
        ? { kind: 'project_transition', projectId: entity.id, transitionId: buttonId }
        : { kind: 'project_action', projectId: entity.id, actionId: buttonId };
  return port.inputsForButton(tx, trigger, actor);
}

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

/** Вычисляет карту «ключ → исполнитель по умолчанию» для шага создания задач (#436). */
export async function resolveDefaultAssigneesMap(params: {
  rule: TaskTemplate['assignee'];
  keys: readonly string[];
  tx: TransactionClient;
  profiles: UserProfileReader;
  resolvePeople: (
    people: Extract<NonNullable<TaskTemplate['assignee']>, { kind: 'people' }>['people'],
  ) => Promise<StepPickOption['assignee']>;
  resolveDepartmentHeads: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}): Promise<ReadonlyMap<string, StepPickOption['assignee']>> {
  const { rule, keys, tx, profiles, resolvePeople, resolveDepartmentHeads } = params;
  if (rule === null || rule.kind === 'ask') return new Map();
  if (rule.kind === 'people') {
    const person = await resolvePeople(rule.people);
    return new Map(keys.map((key) => [key, person] as const));
  }
  const values = keys.filter((key) => key !== '');
  if (rule.kind === 'picked') {
    const names = await resolveAssigneeNames(profiles, values, tx);
    return new Map(values.map((key) => [key, names.get(key) ?? null] as const));
  }
  const heads = await resolveDepartmentHeads(values);
  const names = await resolveAssigneeNames(profiles, [...heads.values()], tx);
  return new Map(
    values.map((key) => {
      const head = heads.get(key);
      return [key, head ? (names.get(head) ?? null) : null] as const;
    }),
  );
}

/** Собирает карту «ключ значения → открытая выдача» с маскировкой невидимых актору задач. */
export function buildIssuedOriginsMap(
  origins: readonly { valueKey: string | null; taskId: string; name: string }[],
  visible: ReadonlySet<string>,
): Map<string, StepPickOption['issued']> {
  const result = new Map<string, StepPickOption['issued']>();
  for (const origin of origins) {
    if (origin.valueKey === null) continue;
    result.set(
      origin.valueKey,
      visible.has(origin.taskId)
        ? { taskId: origin.taskId, name: origin.name }
        : { taskId: null, name: null },
    );
  }
  return result;
}

/**
 * Форма создания типа шаблона для окна (#463, #1808): форма типа (с учётом
 * pre-open ветки старта по контексту места и нажавшего) и значения шаблона
 * по записи-источнику — тот же расчёт, что на нажатии (`runnerTemplateValues`).
 */
export async function buildCreateTaskFormDescriptor(params: {
  tx: TransactionClient;
  catalog: ProcessCatalogReader;
  runner: StepRunner;
  resolveCreation?: ResolveCreationService;
  entity: { kind: 'task' | 'letter' | 'project' | 'node'; id: string };
  actor: WorkflowActor;
  template: TaskTemplate;
  defaults: ReadonlyMap<string, StepPickOption['assignee']>;
  step: Extract<WorkflowStep, { kind: 'create_tasks' }>;
  source: ConditionRecordData;
}): Promise<StepInputDescriptor['form']> {
  const { tx, catalog, runner, resolveCreation, entity, actor, template, defaults, step, source } =
    params;
  const type = await catalog.typeById(template.typeId);
  if (!type || type.archivedAt !== null || type.category !== 'task') return null;
  const values = await runnerTemplateValues(runner, tx, entity, actor, template, step.id);
  const assigneeId = defaults.get('')?.id;
  const projectId = entity.kind === 'project' ? entity.id : source.projectId;
  const nodeId =
    step.place.kind === 'same_folder'
      ? entity.kind === 'node'
        ? entity.id
        : source.nodeId
      : step.place.kind === 'ref_field'
        ? typeof source.values[step.place.field.replace(/^cf\./, '')] === 'string'
          ? (source.values[step.place.field.replace(/^cf\./, '')] as string)
          : null
        : null;
  const parentId = step.place.kind === 'subtask' && entity.kind === 'task' ? entity.id : null;
  const rawCreation = resolveCreation
    ? await resolveCreation.resolveFormForContext(type, {
        actor,
        trustHost: false,
        projectId,
        nodeId,
        parentId,
        tx,
      })
    : effectiveCreationForm(type.creationForm, type.category);
  // Единая политика скрытых пресетов (#432, #1808 security): без `workflow.manage`
  // значения пресетов маскируются, сохраняя лишь признак `preset !== null`.
  const creation = actor.permissions.includes(Permission.WORKFLOW_MANAGE)
    ? rawCreation
    : maskCreationForm(rawCreation);
  return {
    typeId: template.typeId,
    creation,
    defaults: {
      title: values.title,
      ...(values.description ? { description: values.description } : {}),
      ...(assigneeId ? { assigneeId } : {}),
      ...(values.deadline ? { deadline: values.deadline } : {}),
      ...(Object.keys(values.customFields).length > 0
        ? { customFields: values.customFields as StepTaskInput['customFields'] }
        : {}),
    },
  };
}
