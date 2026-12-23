import { z } from 'zod';

import { stepInputDescriptorSchema } from './task-template.schemas.js';

import { Permission } from '../auth/permission.js';
import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import {
  CUSTOM_FIELD_LIMITS,
  customFieldValueSchema,
} from '../custom-fields/custom-field-values.js';
import { deciderSourceSchema } from './decider.js';
import { STEP_LIMITS } from './workflow-steps.schemas.js';
import {
  CONDITION_LIMITS,
  conditionQuerySchema,
  conditionRecordRefSchema,
  DEFAULT_GATE_OVERRIDE,
  gateOverridePolicySchema,
} from './condition-query.js';
import { formulaNodeSchema } from '../custom-fields/formula.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { transitionFormInputSchema, transitionFormSchema } from './transition-form.schemas.js';
import {
  stageColorSchema,
  stageOutcomeSchema,
  taskSystemStateSchema,
  transitionDisplaySchema,
  workflowTransitionIntentSchema,
} from './workflow-primitives.schemas.js';

/**
 * Движок маршрутов «Процессов» (ADR-0020/ADR-0024): глобальный тип → маршрут
 * (стадии + переходы с правилами) через схему «тип → маршрут». Реестр видов
 * правил ЗАКРЫТ: новый вид = расширение union + обработчик в сервисе; сервер
 * отвергает неизвестный вид при чтении (правило в данных без исполнителя в
 * коде — ложная безопасность). Типы процессов — `process-type.schemas.ts`;
 * документ редактора — `workflow-document.schemas.ts`.
 */

const PERMISSION_VALUES = Object.values(Permission) as [Permission, ...Permission[]];

// Роли актора и словарь по категориям вынесены в `workflow-roles.ts`, чтобы
// схемы сбора отметок (#434) ссылались на них без цикла импортов. Реэкспорт
// сохраняет прежние импорты `@nodus/contracts`.
export {
  workflowActorRoleSchema,
  WORKFLOW_ROLES_BY_CATEGORY,
  type WorkflowActorRole,
} from './workflow-roles.js';
import { workflowActorRoleSchema } from './workflow-roles.js';

/** Поля сущности, которые могут требовать гейты `fields_required` (DoR/DoD).
 *  Реестр полей — словарь категории: адаптер отдаёт заполненность по имени.
 *  Текст итога задачи проверяется отдельным валидатором `result_present` (#1441). */
export const workflowRequirableFieldSchema = z.enum([
  'description',
  'deadline',
  'assignee',
  'plannedMinutes',
  /** Поля письма (#463): заполненность отдаёт адаптер письма. */
  'resolution',
  'executor',
  'project',
  'readers',
  'addressee',
  /** Крайний срок проекта (#856): системное поле проекта (остальные — `cf.*`). */
  'endDate',
]);

/** Требуемые поля гейта «Заполнены поля» по категории (#463, #856, #1441): чужое —
 *  `gate_field_not_in_category`. */
export const WORKFLOW_REQUIRABLE_FIELDS_BY_CATEGORY = {
  task: ['description', 'deadline', 'assignee', 'plannedMinutes'],
  letter: ['resolution', 'executor', 'deadline', 'project', 'readers', 'addressee'],
  project: ['description', 'endDate'],
} as const satisfies Record<
  ProcessCategory,
  readonly z.infer<typeof workflowRequirableFieldSchema>[]
>;
export type WorkflowRequirableField = z.infer<typeof workflowRequirableFieldSchema>;

/** Ключ поля гейта «Заполнены поля»: системное поле или кастомное `cf.<uuid>`
 *  (#431, Р7). Union — надмножество: старые документы остаются валидными. */
export const workflowFieldKeySchema = z.union([
  workflowRequirableFieldSchema,
  customFieldKeySchema,
]);
export type WorkflowFieldKey = z.infer<typeof workflowFieldKeySchema>;

/** Условия — КТО видит и может нажать кнопку перехода. Пустой список —
 *  любой, кто может править сущность. Несколько условий — ИЛИ. */
export const workflowConditionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('role_in'), roles: z.array(workflowActorRoleSchema).min(1) }),
  // Только право из каталога (`auth/permission.ts`): опечатка или выдуманное
  // право сделало бы кнопку невидимой всем (security-ревью #378).
  z.object({ kind: z.literal('permission'), permission: z.enum(PERMISSION_VALUES) }),
  // Решающий вне задачи (#433): руководитель автора/исполнителя, сотрудники,
  // поле «Сотрудник(и)», роль в проекте. Одно условие — один источник;
  // несколько источников = «любой из» (условия уже ИЛИ).
  z.object({ kind: z.literal('decider_in'), source: deciderSourceSchema }),
  /** Условие по записям (#635): кнопка видна, только когда выборка истинна.
   *  Считается сервером по живым данным; в обход интерфейса — те же условия. */
  z.object({ kind: z.literal('records'), query: conditionQuerySchema }),
  /** Режим «формула» для редких случаев: формула возвращает истину/ложь. */
  z.object({ kind: z.literal('formula'), formula: formulaNodeSchema }),
  /** Участник открытого сбора отметок на текущем статусе (#464, ADR-0025):
   *  позволяет альтернативной кнопке («Вернуть автору» / «Отклонить») быть
   *  доступной ровно тем, кто сейчас участвует в активном раунде сбора. */
  z.object({ kind: z.literal('press_participant') }),
]);
export type WorkflowCondition = z.infer<typeof workflowConditionSchema>;

/** Шесть прежних видов гейтов (#378) — без настройки обхода; переиспользуются
 *  полной схемой правил и DTO-схемой без изменений. */
const LEGACY_VALIDATOR_OPTIONS = [
  /** Нет незавершённых подзадач. Строго (по умолчанию) мешают подзадачи и
   *  в работе, и на утверждении; `allowReview` — подзадачи на утверждении
   *  не мешают (ADR-0020, дополнение 2). Нет ключа = строго (редактор
   *  пишет только `true`). */
  z.object({ kind: z.literal('no_open_subtasks'), allowReview: z.boolean().optional() }),
  z.object({ kind: z.literal('checklist_complete') }),
  z.object({
    kind: z.literal('fields_required'),
    fields: z.array(workflowFieldKeySchema).min(1).max(CUSTOM_FIELD_LIMITS.gateFields),
  }),
  z.object({ kind: z.literal('time_logged') }),
  z.object({ kind: z.literal('result_present') }),
  /** Приложены файлы итога (#380): у текущей ревизии итога не меньше `min`
   *  живых вложений (kind image|file; стикеры не считаются). */
  z.object({ kind: z.literal('result_files'), min: z.number().int().min(1).max(5) }),
] as const;

/** Валидаторы — гейты DoR/DoD: все должны пройти (И). Полная схема правил
 *  (хранится в маршруте, читается сервером): у records/formula — настройка
 *  обхода. */
export const workflowValidatorSchema = z.discriminatedUnion('kind', [
  ...LEGACY_VALIDATOR_OPTIONS,
  /** Проверка по общей выборке (#635): кнопка видна, но не пускает, пока
   *  выборка не истинна; причина — `title` настройщика со ссылками на
   *  записи-нарушители (видимые актору; невидимые — счётчиком). Шесть прежних
   *  видов остаются заготовками конструктора — опубликованные маршруты
   *  работают как раньше. */
  z.object({
    kind: z.literal('records'),
    title: z.string().trim().min(1).max(CONDITION_LIMITS.titleLength),
    query: conditionQuerySchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
  /** Режим «формула» (#635): формула должна вернуть истину; ошибка формулы
   *  видна настройщику при публикации. */
  z.object({
    kind: z.literal('formula'),
    title: z.string().trim().min(1).max(CONDITION_LIMITS.titleLength),
    formula: formulaNodeSchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
]);
export type WorkflowValidator = z.infer<typeof workflowValidatorSchema>;
export type WorkflowValidatorKind = WorkflowValidator['kind'];

/** Черновиковая схема валидаторов в редакторе: допускает пустой `title` у
 *  проверок `records`/`formula` на время редактирования (пустую подпись ловит
 *  `checkWorkflowDocument` кодом `condition_title_empty`, а на границе
 *  публикации действует строгая `workflowValidatorSchema`). */
export const workflowValidatorDraftSchema = z.discriminatedUnion('kind', [
  ...LEGACY_VALIDATOR_OPTIONS,
  z.object({
    kind: z.literal('records'),
    title: z.string().max(CONDITION_LIMITS.titleLength),
    query: conditionQuerySchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
  z.object({
    kind: z.literal('formula'),
    title: z.string().max(CONDITION_LIMITS.titleLength),
    formula: formulaNodeSchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
]);
export type WorkflowValidatorDraft = z.infer<typeof workflowValidatorDraftSchema>;

/** Валидатор в DTO доступности (кнопка/действие карточки): records/formula
 *  БЕЗ настройки обхода — `override.extraUserIds` (до 50 uuid сотрудников)
 *  не должен уходить каждому, кто видит карточку; обходит ли актор проверку,
 *  решает сервер (`canOverride`). */
export const workflowValidatorDtoSchema = z.discriminatedUnion('kind', [
  ...LEGACY_VALIDATOR_OPTIONS,
  // strict: настройка обхода в DTO — запрет не только semantics, но и
  // синтаксиса (лишний ключ отвергается, а не молча стрипается zod).
  z
    .object({
      kind: z.literal('records'),
      title: z.string().trim().min(1).max(CONDITION_LIMITS.titleLength),
      query: conditionQuerySchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('formula'),
      title: z.string().trim().min(1).max(CONDITION_LIMITS.titleLength),
      formula: formulaNodeSchema,
    })
    .strict(),
]);
export type WorkflowValidatorDto = z.infer<typeof workflowValidatorDtoSchema>;

// Каталог шагов кнопок и правил (#634) — `workflow-steps.schemas.ts`;
// реэкспорт сохраняет импорты `@nodus/contracts`.
export {
  workflowStepSchema,
  WORKFLOW_STEPS_BY_CATEGORY,
  type WorkflowStep,
} from './workflow-steps.schemas.js';
import { workflowStepSchema } from './workflow-steps.schemas.js';

/** Гейты, допустимые в маршруте категории: у писем и проектов задачные факты
 *  (подзадачи, чек-лист, время, итог) не считаются — но заполненность полей и
 *  проверки общей выборки/формул (#635, #856) доступны всем категориям. */
export const WORKFLOW_VALIDATORS_BY_CATEGORY = {
  task: [
    'no_open_subtasks',
    'checklist_complete',
    'fields_required',
    'time_logged',
    'result_present',
    'result_files',
    'records',
    'formula',
  ],
  letter: ['fields_required', 'records', 'formula'],
  project: ['fields_required', 'records', 'formula'],
} as const satisfies Record<ProcessCategory, readonly WorkflowValidator['kind'][]>;

/** Прежнее имя списка шагов `postFunctions` читается как `steps`:
 *  так приходят черновики в браузере, сохранённые до переименования. */
function normalizeLegacyPostFunctions(raw: unknown): unknown {
  if (raw === null || typeof raw !== 'object' || !('postFunctions' in raw)) return raw;
  const { postFunctions, ...rest } = raw as Record<string, unknown>;
  return 'steps' in rest ? rest : { ...rest, steps: postFunctions };
}

/** Правила кнопки на границе публикации: строгая проверка условий, гейтов и шагов. */
export const workflowTransitionRulesSchema = z.preprocess(
  normalizeLegacyPostFunctions,
  z.object({
    conditions: z.array(workflowConditionSchema).default([]),
    validators: z.array(workflowValidatorSchema).default([]),
    steps: z.array(workflowStepSchema).max(STEP_LIMITS.steps).default([]),
  }),
);
export type WorkflowTransitionRules = z.infer<typeof workflowTransitionRulesSchema>;

/** Черновиковые правила кнопки в редакторе и `localStorage`: допускают
 *  промежуточный пустой `title` у проверок `records`/`formula`. */
export const workflowTransitionRulesDraftSchema = z.preprocess(
  normalizeLegacyPostFunctions,
  z.object({
    conditions: z.array(workflowConditionSchema).default([]),
    validators: z.array(workflowValidatorDraftSchema).default([]),
    steps: z.array(workflowStepSchema).max(STEP_LIMITS.steps).default([]),
  }),
);
export type WorkflowTransitionRulesDraft = z.infer<typeof workflowTransitionRulesDraftSchema>;

/** Причина, по которой переход недоступен/заблокирован (UI — подпись
 *  кнопки и диалог перехода; коды — i18n ui.tasks.gate.*). */
export const transitionBlockReasonSchema = z.object({
  kind: z.enum([
    'no_open_subtasks',
    'checklist_complete',
    'fields_required',
    'time_logged',
    'result_present',
    'result_files',
    /** Ни один источник решающих не резолвится в живого человека (#433):
     *  переход виден только обладателю права обхода и требует причину. */
    'decider_vacant',
    /** Проверка общей выборки не пройдена (#635): подпись настройщика + до
     *  CONDITION_LIMITS.reasonRecords записей-нарушителей, видимых актору. */
    'records',
    /** Формула-проверка вернула ложь/ошибку (#635). */
    'formula',
    /** Веха схемы проекта ждёт завершения сведённых в неё работ (#38 п.12, п.17). */
    'scheme_milestone',
  ]),
  /** Для fields_required — какие поля не заполнены (системные и `cf.<id>`). */
  fields: z.array(workflowFieldKeySchema).optional(),
  /** Для no_open_subtasks — сколько подзадач мешают (в строгом режиме
   *  вместе с подзадачами на утверждении). */
  count: z.number().int().min(0).optional(),
  /** Для result_files — сколько файлов итога есть (нужно `min`). */
  min: z.number().int().min(1).max(5).optional(),
  /** Для records — подпись настройки + записи-нарушители и счётчик невидимых
   *  («и ещё N записей, к которым у вас нет доступа» — видимость одна). */
  title: z.string().optional(),
  records: z.array(conditionRecordRefSchema).max(CONDITION_LIMITS.reasonRecords).optional(),
  hiddenCount: z.number().int().min(0).optional(),
  /** Для records — полное число записей-нарушителей проверки: в `records`
   *  попадают только первые видимые (до reasonRecords), хвост интерфейс
   *  показывает строкой «и ещё N записей». */
  totalCount: z.number().int().min(0).optional(),
  /** Для records — выборка превысила потолок CONDITION_LIMITS.selection:
   *  проверка НЕ считалась (fail-closed), записей-нарушителей нет; человек
   *  видит строку «проверка не может быть посчитана». */
  overflow: z.literal(true).optional(),
});
export type TransitionBlockReason = z.infer<typeof transitionBlockReasonSchema>;

/** Доступный текущему пользователю переход сущности (кнопка маршрута).
 *  Переходы, чьи условия «кто» не пройдены, в выдачу не попадают; гейты —
 *  попадают с `blockedBy` (кнопка видна, объясняет причину). Порядок задаёт
 *  сервер: кнопки статуса по `sortOrder`, затем «из любого» (#378). */
export const workflowTransitionSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  toStageId: z.uuid(),
  toStageName: z.string().min(1),
  /** Системное состояние цели (иконка кнопки: закрыть / вернуть / вперёд). */
  toStageState: taskSystemStateSchema,
  /** Итог целевой стадии (null — не «Итог»): «✓ Завершена» / «✕ Отменена». */
  toStageOutcome: stageOutcomeSchema.nullable(),
  /** Цвет и порядок цели — клиент строит оптимистичную стадию без каталога. */
  toStageColor: stageColorSchema,
  toStageOrder: z.number().int().min(0),
  /** Показ в панели процесса: главная / видна / в меню «Ещё» (#378). */
  display: transitionDisplaySchema,
  /** Смысл кнопки (#430): ждёт действия человека или служебная; служебные
   *  не попадают в «Мои действия» (ADR-0026). */
  intent: workflowTransitionIntentSchema,
  blockedBy: z.array(transitionBlockReasonSchema),
  /** Можно ли пройти гейт с причиной (право task.override_gate). */
  canOverride: z.boolean(),
  /** Окно при нажатии (#380): null — окно выключено. Эффективные разделы
   *  (настройка ∪ гейты) собирает `effectiveWindowSections`. */
  form: transitionFormSchema.nullable(),
  /** Префилл формульных слотов окна (#632, Р12): сервер посчитал значения
   *  при открытии; человек может поправить, в тело уходит значением. */
  formPrefill: z.record(z.string(), customFieldValueSchema).optional(),
  /** Окно дозаполнения шагов создания задач (#436); пусто — спрашивать нечего. */
  stepInputs: z.array(stepInputDescriptorSchema).optional(),
  /** Гейты кнопки — для живого списка условий в окне; настройка обхода
   *  (extraUserIds) не уходит клиенту — обходит ли актор, решает сервер. */
  validators: z.array(workflowValidatorDtoSchema),
  /** Является ли переход автоматической вехой схемы проекта (#38 п.12). */
  milestoneAutoApply: z.boolean().optional(),
  /** Список работ, которых ждёт веха (со ссылками для окна маршрута, #38 п.17). */
  milestoneWaiting: z
    .array(
      z.object({
        taskId: z.uuid().nullable(),
        title: z.string(),
        stageName: z.string(),
        folderId: z.uuid().nullable(),
        folderName: z.string().nullable(),
        cardId: z.string(),
      }),
    )
    .optional(),
});
export type WorkflowTransition = z.infer<typeof workflowTransitionSchema>;

/** Выполнение перехода. reason — обязательна при обходе гейта (аудит).
 *  form — введённое в окне; сервер сверяет состав с эффективным окном
 *  (лишнее/пропущенное обязательное → 422 WORKFLOW_TRANSITION_FORM_INVALID). */
export const executeTransitionBodySchema = z
  .object({
    override: z.boolean().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    form: transitionFormInputSchema.optional(),
    /** Человек подтвердил выдачу номера с пустым полем в виде номера
     *  (#630, окно «выдать так / вернуться» после 409 NUMBER_SEGMENT_EMPTY). */
    confirmEmptyNumberParts: z.literal(true).optional(),
  })
  .strict();
export type ExecuteTransitionBody = z.infer<typeof executeTransitionBodySchema>;

/**
 * Тело нажатия действия (#633, #634, CTR-04): окно, обход гейта с причиной и
 * подтверждение выдачи номера с пустой вставкой (`confirmEmptyNumberParts`),
 * т.к. действие поддерживает шаг «Присвоить номер».
 */
export const executeActionBodySchema = z
  .object({
    override: z.boolean().optional(),
    reason: z.string().trim().min(1).max(500).optional(),
    form: transitionFormInputSchema.optional(),
    confirmEmptyNumberParts: z.literal(true).optional(),
  })
  .strict();
export type ExecuteActionBody = z.infer<typeof executeActionBodySchema>;
