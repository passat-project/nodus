/* eslint-disable nodus-internal/max-lines-warn -- проверки шагов каталога (#634, #436): один набор кодов и правил — разбивка спрятала бы общую грамматику редактора и сервера */
import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { FormulaHostKind } from '../custom-fields/formula.js';
import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import { ui } from '../i18n/ru.js';
import type { ConditionSubjectKind } from './condition-query.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { checkQuery } from './workflow-document-condition-check.js';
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
  type CreateTasksPickSource,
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
 *  проекта по его кнопке подключает #856. «Запись, из которой создана
 *  задача» — единичная запись-источник: её меняют поля и перевод. */
const SUBJECTS_BY_STEP: Partial<Record<WorkflowStepKind, readonly ConditionSubjectKind[]>> = {
  set_participants: ORIGIN_SUBJECTS,
  link_records: TASK_SUBJECTS.filter((kind) => kind !== 'self'),
  transition: [...ORIGIN_SUBJECTS, 'created_source'],
  for_each: ORIGIN_SUBJECTS.filter((kind) => kind !== 'self'),
};

const USER_FIELD_TYPES = new Set(['user', 'users']);

/** Атрибуты, из которых шаг «Создать задачи по шаблону» берёт галочки
 *  режима «по задаче на каждое отмеченное» (#436): сотрудники, списки
 *  (варианты справочника) и ссылки на записи — сотрудник, подразделение или
 *  папка значения не дают. Имена типов — контракт атрибутов (`enum`,
 *  `multienum`), а не слова редактора. */
const PICK_FIELD_TYPES = new Set(['user', 'users', 'enum', 'multienum', 'task', 'letter', 'node']);

/** Виды шагов, которые письмо исполняет (словарь категории письма). */
const LETTER_STEP_KINDS: readonly string[] = WORKFLOW_STEPS_BY_CATEGORY.letter;

/** Роли записи, которых у письма нет: постановщик, соисполнители,
 *  наблюдатели. Письмо знает только автора (`creator`). */
const LETTER_RECORD_ROLES = new Set<string>(['assignee', 'coexecutors', 'observers']);

function hostOf(category: ProcessCategory): FormulaHostKind {
  return category === 'letter' ? 'letter' : 'task';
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
    const ctx: StepCheckContext = {
      category,
      opts,
      definitionsById,
      problems,
      ref: owner.ref,
      eventRecord: 'eventRecord' in owner && owner.eventRecord === true,
    };
    const ownerHost = 'host' in owner ? owner.host : hostOf(category);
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
    case 'ref_field': {
      const fieldId = customFieldIdOfKey(selection.subject.field);
      const definition = fieldId !== null ? ctx.definitionsById.get(fieldId) : undefined;
      if (
        definition?.type === 'letter' ||
        definition?.type === 'project' ||
        definition?.type === 'node'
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
      checkCreateTasks(step, host, path, nested, ctx);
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
  // Записи цели — письма, а шаг вида, которого письмо не исполняет (участники,
  // связи): ошибка даже в маршруте задачи. О неподходящей выборке уже сказано
  // выше — не повторяем тот же код дважды.
  if (supported && targetKind === 'letter' && !LETTER_STEP_KINDS.includes(kind)) {
    push(ctx, 'step_target_unsupported', path);
  }
  if (supported && targetKind === 'registry_row') {
    push(ctx, 'step_target_unsupported', path);
  }
  // Поле-ссылка на проект/узел структуры (#634): шаги меняют задачи и письма,
  // а такая выборка даёт проекты/узлы — цель шага их не поддерживает
  // (движок ответил бы `record_unsupported` на каждой записи).
  if (subjects && selection.subject.kind === 'ref_field') {
    const fieldId = customFieldIdOfKey(selection.subject.field);
    const definition = fieldId !== null ? ctx.definitionsById.get(fieldId) : undefined;
    if (
      definition?.type === 'project' ||
      definition?.type === 'node' ||
      definition?.type === 'registry_row'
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
  writes: readonly { field: string; value: { kind: string; formula?: unknown } }[],
  host: FormulaHostKind,
  targetKind: FormulaHostKind,
  path: string,
  ctx: StepCheckContext,
): void {
  for (const write of writes) {
    const id = customFieldIdOfKey(write.field);
    if (id === null) {
      // Системные поля (срок, приоритет) есть только у задачи — у записей
      // цели шага, а не у кнопки; окно перевода приоритет не несёт: перевод
      // задаёт цель, а не разметку записи.
      // Системные поля — словарь категории записи-цели (#463: у письма
      // срок, реквизиты резолюции и люди письма).
      // У строк реестров нет системных полей задачи/письма — допускаются только `cf.<uuid>`.
      const own: readonly string[] =
        targetKind === 'registry_row'
          ? []
          : STEP_SYSTEM_FIELDS_BY_CATEGORY[targetKind === 'letter' ? 'letter' : 'task'];
      if (targetKind === 'letter') {
        // Окно перевода письма полей шага не несёт — о нём говорит проблема
        // шага `step_window_fields_letter`, поштучно поля не повторяем.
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
    if (write.value.kind === 'formula') checkFormula(write.value.formula, host, path, ctx);
    // «Нажавший» (#463) пишется только в поле-человека: системное поле людей
    // письма или атрибут «Сотрудник».
    if (write.value.kind === 'actor' && !actorWritable(write.field, ctx)) {
      push(ctx, 'step_value_actor_invalid', path);
    }
  }
}

function actorWritable(field: string, ctx: StepCheckContext): boolean {
  const id = customFieldIdOfKey(field);
  if (id === null) return (STEP_PERSON_SYSTEM_FIELDS as readonly string[]).includes(field);
  const definition = ctx.definitionsById.get(id);
  return definition === undefined || definition.type === 'user';
}

function checkPeople(
  people: StepPeople,
  host: FormulaHostKind,
  path: string,
  ctx: StepCheckContext,
): void {
  if (people.kind === 'users' && people.userIds.length === 0) push(ctx, 'step_empty', path);
  // Хозяин письма: ролей задачи у него нет (автор есть, руководителя
  // постановщика/ответственного — нет) — исполнить такой источник нечем.
  if (
    host === 'letter' &&
    (people.kind === 'manager_of' ||
      (people.kind === 'record' && LETTER_RECORD_ROLES.has(people.role)))
  ) {
    push(ctx, 'step_people_not_in_category', path);
  }
  // Роли записи (#463) — из словаря категории хозяина шага.
  if (people.kind === 'role') {
    const own: readonly string[] =
      WORKFLOW_ROLES_BY_CATEGORY[host === 'letter' ? 'letter' : 'task'];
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
  checkFormula(text.formula, host, path, ctx);
}

/**
 * Шаг «Создать задачи по шаблону» (#436): шаблон выбран и жив, место
 * исполнимо у хозяина записи (подзадача и связь — только у задачи), поля
 * «папка из поля» и «галочки из поля» — атрибуты записи нужного вида,
 * исполнитель «отмеченный сотрудник» — при галочках из сотрудников, а
 * вложенный в «для каждой записи» шаг окно не спрашивает вовсе (его запись
 * выбирает цикл). Настройка, которую исполнитель шага отверг бы на нажатии,
 * — ошибка публикации (unified-model §7).
 */
function checkCreateTasks(
  step: Extract<CatalogStep, { kind: 'create_tasks' }>,
  host: FormulaHostKind,
  path: string,
  nested: boolean,
  ctx: StepCheckContext,
): void {
  // Пустой шаблон — шаг не настроен (как невыбранная кнопка цели перевода).
  if (!step.templateId) push(ctx, 'step_empty', path);
  const templates = ctx.opts.stepTemplateFacts;
  const template = step.templateId && templates ? templates.get(step.templateId) : undefined;
  if (step.templateId && templates && (!template || template.archived)) {
    push(ctx, 'step_template_unknown', path);
  }
  // Вложенный шаг окна не спрашивает: ни галочек, ни папки, ни исполнителя —
  // окно одно на кнопку, а вложенный шаг идёт по записям цикла (отказ
  // `step_input_missing` на нажатии объяснял бы это хуже публикации).
  if (
    nested &&
    (step.mode.kind === 'per_value' ||
      step.mode.kind === 'rows' ||
      step.place.kind === 'window_folder' ||
      template?.assigneeKind === 'ask' ||
      step.form === true)
  ) {
    push(ctx, 'step_input_nested', path);
  }
  // Форма создания в окне (#463) — у одной задачи: у режима «по каждому»
  // у каждой галочки только исполнитель.
  if (step.form === true && step.mode.kind !== 'single') {
    push(ctx, 'step_form_single_only', path);
  }
  // Подзадача и «рядом, со связью» — места задачи: у письма нет ни
  // родителя-задачи, ни связей задач.
  if ((step.place.kind === 'subtask' || step.place.kind === 'related') && host !== 'task') {
    push(ctx, 'step_target_unsupported', path);
  }
  // Исполнитель «отмеченный сотрудник»: отмеченное обязано быть сотрудником —
  // подразделение или поле-не-сотрудник дали бы задачу на узел справочника,
  // а у одиночного режима отмеченного значения нет вовсе.
  if (
    template?.assigneeKind === 'picked' &&
    (step.mode.kind !== 'per_value' || !picksArePeople(step.mode.source, ctx))
  ) {
    push(ctx, 'step_picked_not_people', path);
  }
  // Галочки-подразделения без списка — в окне нечего отметить.
  if (
    step.mode.kind === 'per_value' &&
    step.mode.source.kind === 'departments' &&
    step.mode.source.ids.length === 0
  ) {
    push(ctx, 'step_pick_field_invalid', path);
  }
  // «Руководитель отмеченного подразделения»: галочки обязаны быть
  // подразделениями — у сотрудника или варианта списка руководителя нет.
  if (
    template?.assigneeKind === 'picked_head' &&
    (step.mode.kind !== 'per_value' || step.mode.source.kind !== 'departments')
  ) {
    push(ctx, 'step_picked_not_departments', path);
  }
  // Без определений атрибутов области проверять ссылки нечем (старые
  // вызовы и редактор до загрузки справочника) — как у людей шага.
  if (!ctx.opts.definitions) return;
  if (step.place.kind === 'ref_field') {
    const definition = definitionOf(step.place.field, ctx);
    if (definition?.type !== 'node') push(ctx, 'step_place_field_not_folder', path);
  }
  if (step.mode.kind === 'per_value' && step.mode.source.kind === 'field') {
    const definition = definitionOf(step.mode.source.field, ctx);
    if (!definition || !PICK_FIELD_TYPES.has(definition.type)) {
      push(ctx, 'step_pick_field_invalid', path);
    }
  }
}

/** Галочки — сотрудники? Подразделения не люди, а поле обязано быть
 *  «Сотрудник»/«Сотрудники». Неизвестное поле (удалённое или справочник ещё
 *  не загружен) не называется здесь: о нём говорит `step_pick_field_invalid`. */
function picksArePeople(source: CreateTasksPickSource, ctx: StepCheckContext): boolean {
  if (source.kind === 'employees') return true;
  if (source.kind === 'departments') return false;
  const definition = definitionOf(source.field, ctx);
  return definition === undefined || USER_FIELD_TYPES.has(definition.type);
}

/** Определение атрибута по ключу `cf.<uuid>` (вне области — undefined). */
function definitionOf(
  field: string,
  ctx: StepCheckContext,
): Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'> | undefined {
  const id = customFieldIdOfKey(field);
  return id !== null ? ctx.definitionsById.get(id) : undefined;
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
