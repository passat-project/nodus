import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { FormulaHostKind } from '../custom-fields/formula.js';
import type { WorkflowCheckOptions } from './workflow-document-check.js';
import type { WorkflowProblem } from './workflow-document.schemas.js';
import type { CatalogStep, CreateTasksPickSource } from './workflow-steps.schemas.js';

/** Типы полей-сотрудников для проверки источника галочек шага `create_tasks`. */
const USER_FIELD_TYPES = new Set(['user', 'users']);

/** Атрибуты, из которых шаг «Создать задачи по шаблону» берёт галочки режима `per_value`. */
const PICK_FIELD_TYPES = new Set(['user', 'users', 'enum', 'multienum', 'task', 'letter', 'node']);

/** Минимальный контекст валидации шага `create_tasks` (#436). */
export interface CreateTasksCheckContext {
  opts: WorkflowCheckOptions;
  definitionsById: ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>;
  push: (code: WorkflowProblem['code'], path: string) => void;
}

/**
 * Проверки шага «Создать задачи по шаблону» (#436): живой шаблон, допустимость
 * места у категории хозяина, вложенные ограничения, поля папки/галочек и исполнитель.
 */
export function checkCreateTasksStep(
  step: Extract<CatalogStep, { kind: 'create_tasks' }>,
  host: FormulaHostKind,
  path: string,
  nested: boolean,
  ctx: CreateTasksCheckContext,
): void {
  if (!step.templateId) ctx.push('step_empty', path);
  const templates = ctx.opts.stepTemplateFacts;
  const template = step.templateId && templates ? templates.get(step.templateId) : undefined;
  if (step.templateId && templates && (!template || template.archived)) {
    ctx.push('step_template_unknown', path);
  }
  if (
    nested &&
    (step.mode.kind === 'per_value' ||
      step.mode.kind === 'rows' ||
      step.place.kind === 'window_folder' ||
      template?.assigneeKind === 'ask' ||
      step.form === true)
  ) {
    ctx.push('step_input_nested', path);
  }
  if (step.form === true && step.mode.kind !== 'single') {
    ctx.push('step_form_single_only', path);
  }
  if ((step.place.kind === 'subtask' || step.place.kind === 'related') && host !== 'task') {
    ctx.push('step_target_unsupported', path);
  }
  if (
    template?.assigneeKind === 'picked' &&
    (step.mode.kind !== 'per_value' || !picksArePeople(step.mode.source, ctx))
  ) {
    ctx.push('step_picked_not_people', path);
  }
  if (
    step.mode.kind === 'per_value' &&
    step.mode.source.kind === 'departments' &&
    step.mode.source.ids.length === 0
  ) {
    ctx.push('step_pick_field_invalid', path);
  }
  if (
    template?.assigneeKind === 'picked_head' &&
    (step.mode.kind !== 'per_value' || step.mode.source.kind !== 'departments')
  ) {
    ctx.push('step_picked_not_departments', path);
  }
  if (!ctx.opts.definitions) return;
  if (step.place.kind === 'ref_field') {
    const definition = definitionOf(step.place.field, ctx);
    if (definition?.type !== 'node') ctx.push('step_place_field_not_folder', path);
  }
  if (step.mode.kind === 'per_value' && step.mode.source.kind === 'field') {
    const definition = definitionOf(step.mode.source.field, ctx);
    if (!definition || !PICK_FIELD_TYPES.has(definition.type)) {
      ctx.push('step_pick_field_invalid', path);
    }
  }
}

/** Проверяет, что источник галочек шага `create_tasks` отдаёт сотрудников. */
function picksArePeople(source: CreateTasksPickSource, ctx: CreateTasksCheckContext): boolean {
  if (source.kind === 'employees') return true;
  if (source.kind === 'departments') return false;
  const definition = definitionOf(source.field, ctx);
  return definition === undefined || USER_FIELD_TYPES.has(definition.type);
}

/** Возвращает определение атрибута по ключу `cf.<uuid>`. */
function definitionOf(
  field: string,
  ctx: CreateTasksCheckContext,
): Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'> | undefined {
  const id = customFieldIdOfKey(field);
  return id !== null ? ctx.definitionsById.get(id) : undefined;
}
