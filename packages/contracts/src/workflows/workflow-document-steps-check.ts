/* eslint-disable nodus-internal/max-lines-warn -- проверки шагов каталога (#634, #436): один набор кодов и правил — разбивка спрятала бы общую грамматику редактора и сервера */
import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { FormulaHostKind } from '../custom-fields/formula.js';
import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import { ui } from '../i18n/ru.js';
import type { ConditionSubjectKind } from './condition-query.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { checkQuery } from './workflow-document-condition-check.js';
import { checkCreateTasksStep } from './workflow-document-create-tasks-check.js';
import {
  checkRegistryLinkField,
  checkRegistryWhere,
  type RegistryStepCheckDeps,
} from './workflow-document-registry-check.js';
import type { WorkflowCheckOptions } from './workflow-document-check.js';
import type { WorkflowDraftDocument, WorkflowProblem } from './workflow-document.schemas.js';
import { WORKFLOW_ROLES_BY_CATEGORY } from './workflow-roles.js';
import { CREATED_RECORD_RULE_EVENTS } from './workflow-rules.schemas.js';
import {
  STEP_PERSON_SYSTEM_FIELDS,
  STEP_SYSTEM_FIELDS_BY_CATEGORY,
  TRANSITION_ONLY_STEP_KINDS,
  WORKFLOW_STEPS_BY_CATEGORY,
  isCatalogStep,
  type CatalogStep,
  type RecordSelection,
  type StepPeople,
  type StepText,
  type WorkflowStep,
  type WorkflowStepKind,
} from './workflow-steps.schemas.js';

/**
 * Проверки шагов кнопок и правил (#634, #448) — часть общей проверки
 * `checkWorkflowDocument` (одна грамматика редактора и сервера): шаг чужой
 * категории или «только для перехода» у действия и правила, пустой шаг,
 * выборка, которую шаг не умеет менять, поле, которого у записей нет, кнопка
 * цели, которой нет (или коллективная — её жмут люди), источник людей не из
 * поля «Сотрудник», формула вне грамматики. Настройка, которую движок принял
 * бы, но не исполнил, — ошибка публикации (unified-model §7).
 *
 * Хозяин шага — не только категория кнопки: выборка «по ссылке из поля»
 * может дать записи другой категории, поэтому шаг проверяется по виду
 * записей своей ЦЕЛИ (`targetKind`).
 */

type OwnerRef = Pick<WorkflowProblem, 'transitionId' | 'actionId' | 'ruleId'>;

/** Факты шагов, которые собирает сервер (без них проверки пропускаются). */
export interface WorkflowStepFacts {
  /** Живые кнопки-переходы опубликованных маршрутов: typeId → id кнопок. */
  transitionsByType?: ReadonlyMap<string, ReadonlySet<string>>;
  /** Коллективные кнопки (#434) — id кнопок со сбором отметок: их жмут
   *  люди, шаг перевода на такую кнопку не публикуется (#448). */
  collectiveTransitions?: ReadonlySet<string>;
  /** Живые шаблоны задач (#436): id → тип, архив и вид исполнителя. Архивный
   *  шаблон из справочника не выпадает (на него ссылаются кнопки) — его
   *  ловит проверка. */
  templates?: ReadonlyMap<string, WorkflowTemplateFacts>;
}

/** Факты шаблона задачи для проверок шага «Создать задачи по шаблону». */
export interface WorkflowTemplateFacts {
  typeId: string;
  archived: boolean;
  /** Правило исполнителя шаблона (`TaskTemplateAssignee['kind']`); null —
   *  правила нет (ответственный — постановщик). */
  assigneeKind: 'people' | 'picked' | 'picked_head' | 'ask' | null;
}

/** Выборки, которые дают задачи: участники, связи и «для каждой записи»
 *  работают только с ними (папка и проект — не задачи). */
const TASK_SUBJECTS: readonly ConditionSubjectKind[] = [
  'self',
  'parent_task',
  'subtasks',
  'relations',
  'folder_tasks',
  'project_tasks',
  'folder_type_tasks',
  'ref_field',
];

/** Задачи, созданные шагами из этой записи (#635, #436): множество задач —
 *  его меняют участники, перевод и «для каждой записи»; связь (`link_records`)
 *  его не задаёт: у связи другая сторона — сама эта запись. */
const ORIGIN_SUBJECTS: readonly ConditionSubjectKind[] = [...TASK_SUBJECTS, 'created_from_this'];

/** Что умеет менять шаг (вид шага → допустимые субъекты выборки). Перевод
 *  проекта по его кнопке подключён в #856 (`project` + `ref_field` на проект).
 *  «Запись, из которой создана задача» — единичная запись-источник. */
const SUBJECTS_BY_STEP: Partial<Record<WorkflowStepKind, readonly ConditionSubjectKind[]>> = {
  set_participants: ORIGIN_SUBJECTS,
  link_records: TASK_SUBJECTS.filter((kind) => kind !== 'self'),
  transition: [...ORIGIN_SUBJECTS, 'created_source', 'project'],
  for_each: ORIGIN_SUBJECTS.filter((kind) => kind !== 'self'),
};

const USER_FIELD_TYPES = new Set(['user']);

/** Виды шагов, которые письмо и проект исполняют (словари категорий). */
const LETTER_STEP_KINDS: readonly string[] = WORKFLOW_STEPS_BY_CATEGORY.letter;
const PROJECT_STEP_KINDS: readonly string[] = WORKFLOW_STEPS_BY_CATEGORY.project;

/** Роли записи, которых у письма нет: постановщик, соисполнители,
 *  наблюдатели. Письмо знает только автора (`creator`). */
const LETTER_RECORD_ROLES = new Set<string>(['assignee', 'coexecutors', 'observers']);

/** Преобразует категорию маршрута в носитель формул (`FormulaHostKind`). */
function hostOf(category: ProcessCategory): FormulaHostKind {
  if (category === 'letter') return 'letter';
  if (category === 'project') return 'project';
  return 'task';
}

/** «Шаг 2» / «Шаг 2.1» — деталь проблемы: какой именно шаг списка. */
function stepLabel(path: string): string {
  return `${ui.automation.steps.stepNumber} ${path}`;
}

export function checkStepProblems(
  doc: WorkflowDraftDocument,
  opts: WorkflowCheckOptions,
): WorkflowProblem[] {
  if (!opts.category) return [];
  const category = opts.category;
  const problems: WorkflowProblem[] = [];
  const definitionsById = new Map(
    (opts.definitions ?? []).map((definition) => [definition.id, definition]),
  );
  const owners = [
    ...doc.transitions.map((t) => ({
      steps: t.rules.steps,
      ref: { transitionId: t.id },
      action: false,
      // У кнопки-перехода путь шага — просто номер.
      prefix: '',
    })),
    ...(doc.actions ?? []).map((a) => ({
      steps: a.rules.steps,
      ref: { actionId: a.id },
      action: true,
      prefix: '',
    })),
    // Правила (#448) — как действия: «до смены статуса» у правила нет.
    // Путь шага несёт номер правила («1.2») — проблем несколько, и
    // настройщик ищет шаг по списку правил.
    ...(doc.rules ?? []).map((rule, index) => ({
      steps: rule.steps,
      ref: { ruleId: rule.id },
      action: true,
      prefix: `${index + 1}.`,
      host:
        rule.event.kind === 'registry_row_created' ||
        rule.event.kind === 'registry_row_updated' ||
        rule.event.kind === 'registry_row_deleted'
          ? ('registry_row' as FormulaHostKind)
          : hostOf(category),
      // «Запись события» (#463): созданная задача у событий «созданная
      // задача получила итог / вернулась в работу».
      eventRecord: (CREATED_RECORD_RULE_EVENTS as readonly string[]).includes(rule.event.kind),
    })),
  ];
  for (const owner of owners) {
    const ownerHost = 'host' in owner ? owner.host : hostOf(category);
    const ctx: StepCheckContext = {
      category,
      opts,
      definitionsById,
      problems,
      ref: owner.ref,
      eventRecord: 'eventRecord' in owner && owner.eventRecord === true,
      rootHost: ownerHost,
    };
    owner.steps.forEach((step, index) => {
      // Путь шага — с номером правила у правил (#448). Окна у правила нет:
      // его шаги, как вложенные в цикл, не могут спрашивать ввод (#436).
      checkStep(
        step,
        `${owner.prefix}${index + 1}`,
        ownerHost,
        owner.action,
        'ruleId' in owner.ref,
        ctx,
      );
    });
  }
  return problems;
}

interface StepCheckContext {
  category: ProcessCategory;
  opts: WorkflowCheckOptions;
  definitionsById: Map<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>;
  problems: WorkflowProblem[];
  ref: OwnerRef;
  /** У владельца есть «запись события» (правило на созданную задачу). */
  eventRecord: boolean;
  /** Исходный вид записи-триггера/кнопки (для формул с `source: 'trigger'` внутри `for_each`). */
  rootHost: FormulaHostKind;
}

/** Хозяин записей выборки: определяет вид записей, над которыми выполняется
 *  шаг (`project`, `node`, `letter`, `task` или цель `ref_field`), чтобы
 *  корректно валидировать системные поля и атрибуты цели. */
function selectionHost(selection: RecordSelection, ctx: StepCheckContext): FormulaHostKind {
  switch (selection.subject.kind) {
    case 'project':
      return 'project';
    case 'project_folders':
      return 'node';
    case 'replies':
      return 'letter';
    case 'registry_rows':
      return 'registry_row';
    case 'ref_field': {
      const fieldId = customFieldIdOfKey(selection.subject.field);
      const definition = fieldId !== null ? ctx.definitionsById.get(fieldId) : undefined;
      if (
        definition?.type === 'letter' ||
        definition?.type === 'project' ||
        definition?.type === 'node' ||
        definition?.type === 'registry_row'
      ) {
        return definition.type;
      }
      return 'task';
    }
    default:
      return 'task';
  }
}

/** Вид записей цели шага: «эта запись» — хозяин шага (категория кнопки),
 *  выборка — записи выборки. Шаг меняет записи цели, а не кнопки, поэтому
 *  словарь, системные поля и окно перевода проверяются по нему. */
function targetKindOf(
  step: CatalogStep,
  host: FormulaHostKind,
  ctx: StepCheckContext,
): FormulaHostKind {
  if (!('target' in step)) return host;
  return step.target.subject.kind === 'self' ? host : selectionHost(step.target, ctx);
}

function push(ctx: StepCheckContext, code: WorkflowProblem['code'], path: string): void {
  ctx.problems.push({ code, severity: 'error', ...ctx.ref, detail: stepLabel(path) });
}

function checkStep(
  step: WorkflowStep,
  path: string,
  host: FormulaHostKind,
  inAction: boolean,
  nested: boolean,
  ctx: StepCheckContext,
): void {
  const allowed: readonly string[] = WORKFLOW_STEPS_BY_CATEGORY[ctx.category];
  // Словарь категории у переходов проверяет checkCategoryDictionary; у
  // действия — здесь (действие появилось позже словаря).
  if (inAction && !allowed.includes(step.kind)) push(ctx, 'step_not_in_category', path);
  // Хост-строка реестра не имеет карточки задачи/письма: уведомления, чат, создание задач,
  // связи и смена участников на хосте-строке реестра не поддерживаются (#636).
  if (
    host === 'registry_row' &&
    (step.kind === 'notify' ||
      step.kind === 'post_message' ||
      step.kind === 'create_tasks' ||
      step.kind === 'link_records' ||
      step.kind === 'set_participants')
  ) {
    push(ctx, 'step_not_in_category', path);
  }
  if (inAction && (TRANSITION_ONLY_STEP_KINDS as readonly string[]).includes(step.kind)) {
    push(ctx, 'step_not_for_action', path);
  }
  // Серийный номер без поля — принадлежность письма (серия из
  // `config.numbering` типа): у действия задача номер так не получает.
  if (inAction && step.kind === 'assign_number' && !step.fieldId) {
    push(ctx, 'step_not_for_action', path);
  }
  if (!isCatalogStep(step)) return;

  // Записи цели шага: шаг меняет их, а не записи кнопки (выборка «по ссылке
  // из поля» может дать письма даже в маршруте задачи).
  const targetKind = targetKindOf(step, host, ctx);

  if (step.condition?.kind === 'records') {
    checkQuery(step.condition.query, ctx.ref, ctx.opts, ctx.definitionsById, ctx.problems);
  } else if (step.condition?.kind === 'formula') {
    checkFormula(step.condition.formula, host, path, ctx);
  }

  switch (step.kind) {
    case 'set_fields':
      checkSelection(step.kind, step.target, targetKind, path, ctx);
      if (step.writes.length === 0) push(ctx, 'step_empty', path);
      checkWrites(step.kind, step.writes, host, targetKind, path, ctx);
      return;
    case 'set_participants':
      checkSelection(step.kind, step.target, targetKind, path, ctx);
      if (step.assignee === null && step.coexecutors === null && step.observers === null) {
        push(ctx, 'step_empty', path);
      }
      for (const people of [step.assignee, step.coexecutors, step.observers]) {
        if (people) checkPeople(people, host, path, ctx);
      }
      return;
    case 'link_records':
      checkSelection(step.kind, step.target, targetKind, path, ctx);
      return;
    case 'transition': {
      checkSelection(step.kind, step.target, targetKind, path, ctx);
      // Окно перевода письма полей не несёт: поля шага — ошибка шага целиком,
      // поштучно их не перечисляем.
      if (targetKind === 'letter' && step.writes.length > 0) {
        push(ctx, 'step_window_fields_letter', path);
      }
      const known = ctx.opts.stepTransitionFacts;
      if (step.to.kind === 'button' && (!step.to.typeId || !step.to.transitionId)) {
        push(ctx, 'step_empty', path);
      } else if (step.to.kind === 'button') {
        if (known && !known.get(step.to.typeId)?.has(step.to.transitionId)) {
          push(ctx, 'step_transition_unknown', path);
        } else if (ctx.opts.stepCollectiveFacts?.has(step.to.transitionId)) {
          // Отметки ставит человек: шаг правила или кнопки коллективную
          // кнопку не нажимает — движок ответил бы `blocked` (#448).
          push(ctx, 'step_transition_collective', path);
        }
      }
      checkWrites(step.kind, step.writes, host, targetKind, path, ctx);
      if (typeof step.comment === 'object') checkText(step.comment, host, path, ctx);
      if (step.result) checkText(step.result, host, path, ctx);
      return;
    }
    case 'for_each':
      checkSelection(step.kind, step.target, targetKind, path, ctx);
      if (step.steps.length === 0) push(ctx, 'step_empty', path);
      // Хозяин вложенного шага — запись выборки: поле-ссылка на письмо даёт
      // письма, остальные выборки — задачи.
      step.steps.forEach((nestedStep, index) => {
        checkStep(nestedStep, `${path}.${index + 1}`, targetKind, inAction, true, ctx);
      });
      return;
    case 'notify':
      if (step.recipients.length === 0) push(ctx, 'step_empty', path);
      for (const people of step.recipients) checkPeople(people, host, path, ctx);
      checkText(step.text, host, path, ctx);
      return;
    case 'add_registry_row':
      if (!step.registryId) push(ctx, 'step_empty', path);
      if (step.saveToField) {
        checkRegistryLinkField(step.saveToField, step.registryId, path, registryDeps(ctx));
      }
      checkWrites(step.kind, step.writes, host, 'registry_row', path, ctx);
      return;
    case 'update_registry_row':
      if (!step.registryId || step.writes.length === 0) push(ctx, 'step_empty', path);
      if (step.scope === 'ref_field') {
        if (!step.refField) push(ctx, 'step_empty', path);
        else checkRegistryLinkField(step.refField, step.registryId, path, registryDeps(ctx));
      }
      checkRegistryWhere(step.where, host, path, registryDeps(ctx));
      checkWrites(step.kind, step.writes, host, 'registry_row', path, ctx);
      return;
    case 'delete_registry_row':
      if (!step.registryId) push(ctx, 'step_empty', path);
      if (step.scope === 'ref_field') {
        if (!step.refField) push(ctx, 'step_empty', path);
        else checkRegistryLinkField(step.refField, step.registryId, path, registryDeps(ctx));
      }
      checkRegistryWhere(step.where, host, path, registryDeps(ctx));
      return;
    case 'post_message':
      checkText(step.text, host, path, ctx);
      // Итог записи события (#463) — только у правила, где эта запись есть.
      if (step.attach === 'event_result' && !ctx.eventRecord) {
        push(ctx, 'step_event_record_unavailable', path);
      }
      return;
    case 'create_tasks':
      checkCreateTasksStep(step, host, path, nested, {
        opts: ctx.opts,
        definitionsById: ctx.definitionsById,
        push: (code, stepPath) => push(ctx, code, stepPath),
      });
      return;
  }
}

function checkSelection(
  kind: WorkflowStepKind,
  selection: RecordSelection,
  targetKind: FormulaHostKind,
  path: string,
  ctx: StepCheckContext,
): void {
  const subjects = SUBJECTS_BY_STEP[kind];
  const supported = !subjects || subjects.includes(selection.subject.kind);
  if (!supported) push(ctx, 'step_target_unsupported', path);
  // Записи цели — письма или проекты, а шаг вида, которого категория не
  // исполняет (участники, связи): ошибка даже в маршруте задачи.
  if (supported && targetKind === 'letter' && !LETTER_STEP_KINDS.includes(kind)) {
    push(ctx, 'step_target_unsupported', path);
  }
  if (supported && targetKind === 'project' && !PROJECT_STEP_KINDS.includes(kind)) {
    push(ctx, 'step_target_unsupported', path);
  }
  if (supported && targetKind === 'registry_row') {
    push(ctx, 'step_target_unsupported', path);
  }
  // Поле-ссылка на узел/строку реестра (или проект для не-перевода): шаги
  // участников/связей/цикла их не поддерживают (#634, #856).
  if (subjects && selection.subject.kind === 'ref_field') {
    const fieldId = customFieldIdOfKey(selection.subject.field);
    const definition = fieldId !== null ? ctx.definitionsById.get(fieldId) : undefined;
    if (
      definition?.type === 'node' ||
      definition?.type === 'registry_row' ||
      (definition?.type === 'project' && kind !== 'transition')
    ) {
      push(ctx, 'step_target_unsupported', path);
    }
  }
  // Выборка шага — та же грамматика, что у проверок (#635): субъект
  // категории, живые типы/статусы/виды папок, совместимость операторов.
  checkQuery(
    { ...selection, quantifier: 'all' },
    ctx.ref,
    ctx.opts,
    ctx.definitionsById,
    ctx.problems,
  );
}

/** Адаптер контекста для проверок шагов реестров (`workflow-document-registry-check.ts`). */
function registryDeps(ctx: StepCheckContext): RegistryStepCheckDeps {
  return {
    opts: ctx.opts,
    definitionsById: ctx.definitionsById,
    push: (code, path) => push(ctx, code, path),
    checkFormula: (ast, host, path) => checkFormula(ast, host, path, ctx),
  };
}

function checkWrites(
  kind: WorkflowStepKind,
  writes: readonly {
    field: string;
    value: { kind: string; formula?: unknown; source?: 'host' | 'trigger' };
  }[],
  host: FormulaHostKind,
  targetKind: FormulaHostKind,
  path: string,
  ctx: StepCheckContext,
): void {
  for (const write of writes) {
    const id = customFieldIdOfKey(write.field);
    if (id === null) {
      // Системные поля — словарь категории записи-цели (#463, #856).
      // У строк реестров и папок системных полей шагов нет — только `cf.<uuid>`.
      const own: readonly string[] =
        targetKind === 'registry_row' || targetKind === 'node'
          ? []
          : STEP_SYSTEM_FIELDS_BY_CATEGORY[targetKind];
      if (targetKind === 'letter') {
        if (kind !== 'transition' && !own.includes(write.field)) {
          push(ctx, 'step_field_unsupported', path);
        }
      } else if (!own.includes(write.field)) {
        push(ctx, 'step_field_unsupported', path);
      } else if (kind === 'transition' && write.field === 'priority') {
        push(ctx, 'step_window_priority', path);
      }
    } else if (ctx.opts.customFields && !ctx.opts.customFields.active.has(id)) {
      push(ctx, 'custom_field_unknown', path);
    }
    if (write.value.kind === 'formula') {
      const formulaHost = write.value.source === 'trigger' ? ctx.rootHost : host;
      checkFormula(write.value.formula, formulaHost, path, ctx);
    }
    if (write.value.kind === 'actor' && !actorWritable(write.field, ctx)) {
      push(ctx, 'step_value_actor_invalid', path);
    }
  }
}

function actorWritable(field: string, ctx: StepCheckContext): boolean {
  const id = customFieldIdOfKey(field);
  if (id === null) return (STEP_PERSON_SYSTEM_FIELDS as readonly string[]).includes(field);
  const definition = ctx.definitionsById.get(id);
  return (
    definition === undefined ||
    (definition.type === 'user' && definition.settings?.multiple !== true)
  );
}

function checkPeople(
  people: StepPeople,
  host: FormulaHostKind,
  path: string,
  ctx: StepCheckContext,
): void {
  if (people.kind === 'users' && people.userIds.length === 0) push(ctx, 'step_empty', path);
  // Хозяин письма или проекта: ролей задачи у него нет — исполнить такой источник нечем.
  if (
    host === 'letter' &&
    (people.kind === 'manager_of' ||
      (people.kind === 'record' && LETTER_RECORD_ROLES.has(people.role)))
  ) {
    push(ctx, 'step_people_not_in_category', path);
  }
  if (host === 'project' && (people.kind === 'manager_of' || people.kind === 'record')) {
    push(ctx, 'step_people_not_in_category', path);
  }
  // Роли записи (#463, #856) — из словаря категории хозяина шага.
  if (people.kind === 'role') {
    const own: readonly string[] =
      host === 'letter' || host === 'project' || host === 'task'
        ? WORKFLOW_ROLES_BY_CATEGORY[host]
        : [];
    if (people.roles.some((role) => !own.includes(role))) {
      push(ctx, 'step_people_not_in_category', path);
    }
  }
  if (people.kind !== 'field') return;
  const id = customFieldIdOfKey(people.field);
  const definition = id !== null ? ctx.definitionsById.get(id) : undefined;
  if (definition && !USER_FIELD_TYPES.has(definition.type)) {
    push(ctx, 'step_people_field_not_user', path);
  }
}

function checkText(text: StepText, host: FormulaHostKind, path: string, ctx: StepCheckContext) {
  if (text.kind === 'text') {
    if (text.text.trim().length === 0) push(ctx, 'step_empty', path);
    return;
  }
  const formulaHost = text.source === 'trigger' ? ctx.rootHost : host;
  checkFormula(text.formula, formulaHost, path, ctx);
}

function checkFormula(ast: unknown, host: FormulaHostKind, path: string, ctx: StepCheckContext) {
  if ((ast as object | null) === null) {
    push(ctx, 'condition_formula_missing', path);
    return;
  }
  const issue = checkFormulaShape(ast, host)[0];
  if (!issue) return;
  ctx.problems.push({
    code: 'formula_invalid',
    severity: 'error',
    ...ctx.ref,
    detail: `${stepLabel(path)}: ${ui.formulas.shapeIssues[issue.code]}`,
  });
}
