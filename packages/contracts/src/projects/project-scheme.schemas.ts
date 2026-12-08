import { z } from 'zod';

import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { formulaNodeSchema, formulaRelationKindSchema } from '../custom-fields/formula.js';
import {
  flowHandleIdSchema,
  flowPointSchema,
  workflowDetailSchema,
  workflowDocumentSchema,
} from '../workflows/workflow-document.schemas.js';
import {
  STEP_LIMITS,
  stepConditionSchema,
  stepFieldWriteSchema,
} from '../workflows/workflow-steps.schemas.js';
import { folderTreeNodeIdSchema, projectFolderTreeSchema } from './folder-tree.schemas.js';
import { projectRoleSchema } from './project-primitives.schemas.js';
import { projectTypeRolesSchema } from './project-roles.schemas.js';

/**
 * Схема проекта: области папок, карточки работ, связи «сама» и «по кнопке»,
 * вехи, своя копия схемы у проекта и превью стартовых работ (#38, ADR-0065 п.4–12).
 *
 * Все идентификаторы внутри схемы — устойчивые строки (UUID или короткие ключи),
 * чтобы копирование схемы из типа в проект перенумеровывало только ссылки на
 * `stageId` и `transitionId` маршрута проекта.
 */

/** Ограничения документа схемы проекта. */
export const PROJECT_SCHEME_LIMITS = {
  areas: 100,
  cards: 120,
  edges: 300,
  milestones: 80,
  workdaysMax: 3650,
  reasonMin: 3,
  reasonMax: 1000,
} as const;

/** Устойчивый идентификатор элемента схемы проекта (области, карточки, связи). */
export const schemeElementIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9_:-]+$/, 'invalid scheme element id');

/** Область папки на холсте схемы проекта (соответствует узлу дерева папок). */
export const projectSchemeAreaSchema = z
  .object({
    /** Идентификатор области (обычно равен `treeNodeId`). */
    id: schemeElementIdSchema,
    /** Ссылка на узел дерева папок проекта. */
    treeNodeId: folderTreeNodeIdSchema,
    /** Условие включения области по полям проекта (#635); `null` — всегда включена. */
    condition: stepConditionSchema.nullable().default(null),
    /** Свёрнута ли область на холсте. */
    collapsed: z.boolean().default(false),
    /** Позиция левого верхнего угла области на холсте. */
    position: flowPointSchema,
    /** Габариты области на холсте (если заданы вручную). */
    width: z.number().finite().min(160).max(4000).optional(),
    height: z.number().finite().min(100).max(4000).optional(),
  })
  .strict();
export type ProjectSchemeArea = z.infer<typeof projectSchemeAreaSchema>;

/** Исполнитель карточки работы (#38 п.3, ADR-0065 п.4 и п.10). */
export const projectSchemeAssigneeSchema = z.discriminatedUnion('kind', [
  /** Встроенная роль проекта (руководитель, помощник, участник, наблюдатель). */
  z.object({ kind: z.literal('project_role'), role: projectRoleSchema }).strict(),
  /** Именованная роль типа проекта (атрибут проекта типа «Сотрудник»). */
  z.object({ kind: z.literal('project_type_role'), fieldId: z.uuid() }).strict(),
  /** Выбирает тот, кто запускает (в стартовой форме или окне кнопки). */
  z.object({ kind: z.literal('ask') }).strict(),
]);
export type ProjectSchemeAssignee = z.infer<typeof projectSchemeAssigneeSchema>;

/** Срок задачи, создаваемой карточкой работы (#38 п.2). */
export const projectSchemeDeadlineSchema = z.discriminatedUnion('kind', [
  /** Без срока. */
  z.object({ kind: z.literal('none') }).strict(),
  /** Через N рабочих дней от момента создания задачи. */
  z
    .object({
      kind: z.literal('workdays'),
      days: z.number().int().min(1).max(PROJECT_SCHEME_LIMITS.workdaysMax),
    })
    .strict(),
  /** Задаёт запускающий в стартовой форме или окне кнопки. */
  z.object({ kind: z.literal('ask') }).strict(),
]);
export type ProjectSchemeDeadline = z.infer<typeof projectSchemeDeadlineSchema>;

/** Сколько работ создаёт карточка (#38 п.4): одну или по одной на каждое отмеченное. */
export const projectSchemeQuantitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('single') }).strict(),
  z
    .object({
      kind: z.literal('per_pick'),
      /** Источник отметок в окне кнопки: сотрудники, подразделения, поле или папки областей схемы. */
      source: z.enum(['employees', 'departments', 'field', 'scheme_areas']),
      /** Ключ поля для источника `field`. */
      field: customFieldKeySchema.optional(),
      /** Идентификаторы подразделений для источника `departments`. */
      departmentIds: z.array(z.uuid()).max(50).optional(),
      /** Идентификаторы областей схемы (`ProjectSchemeArea.id`), чьи папки предлагаются в окне. */
      areaIds: z.array(schemeElementIdSchema).max(50).optional(),
      /** Области, отмеченные по умолчанию в окне кнопки. */
      defaultAreaIds: z.array(schemeElementIdSchema).max(50).optional(),
      /** При повторном запуске на новой работе той же папки — предвыбирать прежних получателей. */
      reusePreviousOnRepeat: z.boolean().default(false),
      /** Защита от повтора «уже выдано» для незакрытых созданных задач (#436). */
      untilClosed: z.boolean().default(true),
      /**
       * Поле создаваемой задачи типа «Ссылка на папку» (`cf.<uuid>`),
       * куда записывается id выбранной папки-получателя (для `scheme_areas`).
       */
      targetFolderField: customFieldKeySchema.optional(),
      /**
       * Поле создаваемой задачи типа «Сотрудник» (`cf.<uuid>`),
       * куда записывается выбранный получатель (опционально, если получатель ≠ исполнитель).
       */
      recipientField: customFieldKeySchema.optional(),
      /** Назначать ли выбранного человека исполнителем задачи (false — исполнитель берётся от карточки, а получатель пишется в `recipientField`). */
      assignToPicked: z.boolean().default(true),
    })
    .strict(),
]);
export type ProjectSchemeQuantity = z.infer<typeof projectSchemeQuantitySchema>;

/** Где размещается создаваемая карточкой задача. */
export const projectSchemeCardPlaceSchema = z.enum([
  'area_folder',
  'source_subtask',
  'source_related',
]);
export type ProjectSchemeCardPlace = z.infer<typeof projectSchemeCardPlaceSchema>;

/** Карточка работы на холсте схемы проекта (#38 п.2–6, п.9, п.11). */
export const projectSchemeCardSchema = z
  .object({
    id: schemeElementIdSchema,
    /** Область папки, к которой принадлежит карточка (`null` — работа уровня проекта). */
    areaId: schemeElementIdSchema.nullable(),
    /** Тип создаваемой задачи (`process_types.id`, категория `task`). */
    typeId: z.uuid(),
    /** Название карточки на холсте. */
    name: z.string().trim().min(1).max(120),
    /** Название создаваемой задачи (формула с подстановками). */
    title: formulaNodeSchema,
    /** Описание создаваемой задачи (формула или `null`). */
    description: formulaNodeSchema.nullable().default(null),
    /** Задаваемые значения полей задачи. */
    fields: z.array(stepFieldWriteSchema).max(STEP_LIMITS.writes).default([]),
    /** Правило срока задачи. */
    deadline: projectSchemeDeadlineSchema.default({ kind: 'none' }),
    /** Правило исполнителя задачи. */
    assignee: projectSchemeAssigneeSchema,
    /** Кто создаёт работу: `scheme` — схема, `human` — человек вручную/действием папки. */
    createdBy: z.enum(['scheme', 'human']).default('scheme'),
    /** Сколько задач создаётся при срабатывании карточки. */
    quantity: projectSchemeQuantitySchema.default({ kind: 'single' }),
    /** Куда помещать задачу: в папку области, подзадачей или связанной с работой-источником. */
    place: projectSchemeCardPlaceSchema.default('area_folder'),
    /** Вид связи для `place === 'source_related'`. */
    relation: formulaRelationKindSchema.optional(),
    /** Режим нескольких входящих связей: ждать все или создавать по работе на каждую. */
    joinMode: z.enum(['all', 'each']).default('all'),
    /** Условие включения карточки по полям проекта (#635); `null` — всегда включена. */
    condition: stepConditionSchema.nullable().default(null),
    /** Включена ли карточка (в идущем проекте сработавшее выключается, а не удаляется). */
    enabled: z.boolean().default(true),
    /** Свёрнуты ли выходы по статусам на карточке холста. */
    portsCollapsed: z.boolean().default(true),
    /** Позиция карточки (в координатах области, если `areaId !== null`, иначе холста). */
    position: flowPointSchema,
  })
  .strict();
export type ProjectSchemeCard = z.infer<typeof projectSchemeCardSchema>;

/** Источник связи схемы проекта (#38 п.7–8). */
export const projectSchemeEdgeSourceSchema = z.discriminatedUnion('kind', [
  /** От статуса проекта (связь «сама» при переходе проекта в статус). */
  z.object({ kind: z.literal('project_stage'), stageId: z.string().min(1).max(64) }).strict(),
  /** От кнопки перехода проекта (связь «по кнопке»). */
  z
    .object({ kind: z.literal('project_transition'), transitionId: z.string().min(1).max(64) })
    .strict(),
  /** От действия проекта без смены статуса (связь «по кнопке»). */
  z.object({ kind: z.literal('project_action'), actionId: z.string().min(1).max(64) }).strict(),
  /** От карточки работы (триггер по статусу/полю или кнопка/действие её маршрута). */
  z
    .object({
      kind: z.literal('card'),
      cardId: schemeElementIdSchema,
      trigger: z.enum([
        'stage_reached',
        'stage_at_least',
        'completed',
        'field_changed',
        'button',
        'action',
      ]),
      /** Идентификатор статуса маршрута типа работы (для `stage_reached`/`stage_at_least`). */
      stageId: z.uuid().optional(),
      /** Идентификатор кнопки перехода маршрута типа работы (для `button`). */
      transitionId: z.uuid().optional(),
      /** Идентификатор действия маршрута типа работы (для `action`). */
      actionId: z.uuid().optional(),
      /** Ключ поля (для `field_changed`). */
      fieldKey: z.string().min(1).max(64).optional(),
      /** Дополнительное условие срабатывания (#635). */
      condition: stepConditionSchema.nullable().optional(),
    })
    .strict(),
  /** От действия типа папки (связь «по кнопке»). */
  z
    .object({
      kind: z.literal('folder_action'),
      areaId: schemeElementIdSchema,
      actionId: z.string().min(1).max(64),
    })
    .strict(),
]);
export type ProjectSchemeEdgeSource = z.infer<typeof projectSchemeEdgeSourceSchema>;

/** Цель связи схемы проекта: карточка работы или веха (переход статуса проекта). */
export const projectSchemeEdgeTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('card'), cardId: schemeElementIdSchema }).strict(),
  z
    .object({ kind: z.literal('project_transition'), transitionId: z.string().min(1).max(64) })
    .strict(),
]);
export type ProjectSchemeEdgeTarget = z.infer<typeof projectSchemeEdgeTargetSchema>;

/** Связь на холсте схемы проекта: «сама» (триггер) или «по кнопке» (с окном подтверждения). */
export const projectSchemeEdgeSchema = z
  .object({
    id: schemeElementIdSchema,
    mode: z.enum(['auto', 'by_button']),
    source: projectSchemeEdgeSourceSchema,
    target: projectSchemeEdgeTargetSchema,
    /** Включена ли связь (сработавшую связь в идущем проекте можно выключить). */
    enabled: z.boolean().default(true),
    /** Точка подключения на источнике. */
    sourceHandle: flowHandleIdSchema.optional(),
    /** Точка подключения на цели. */
    targetHandle: flowHandleIdSchema.optional(),
    /** Положение подписи вдоль стрелки (0..1). */
    labelT: z.number().min(0).max(1).optional(),
  })
  .strict();
export type ProjectSchemeEdge = z.infer<typeof projectSchemeEdgeSchema>;

/** Отметка вехи на переходе статуса проекта (#38 п.12). */
export const projectSchemeMilestoneSchema = z
  .object({
    transitionId: z.string().min(1).max(64),
    /** Применять переход автоматически, когда выполнены все сведённые в него связи. */
    autoApply: z.boolean().default(true),
  })
  .strict();
export type ProjectSchemeMilestone = z.infer<typeof projectSchemeMilestoneSchema>;

/** Полный документ схемы работ типа проекта / экземпляра проекта. */
export const projectSchemeDocumentSchema = z
  .object({
    areas: z.array(projectSchemeAreaSchema).max(PROJECT_SCHEME_LIMITS.areas).default([]),
    cards: z.array(projectSchemeCardSchema).max(PROJECT_SCHEME_LIMITS.cards).default([]),
    edges: z.array(projectSchemeEdgeSchema).max(PROJECT_SCHEME_LIMITS.edges).default([]),
    milestones: z
      .array(projectSchemeMilestoneSchema)
      .max(PROJECT_SCHEME_LIMITS.milestones)
      .default([]),
  })
  .strict();
export type ProjectSchemeDocument = z.infer<typeof projectSchemeDocumentSchema>;

/** Пустая схема по умолчанию. */
export const EMPTY_PROJECT_SCHEME: ProjectSchemeDocument = {
  areas: [],
  cards: [],
  edges: [],
  milestones: [],
};

/** Толерантное чтение документа схемы из JSONB. */
export function projectSchemeOf(raw: unknown): ProjectSchemeDocument {
  const parsed = projectSchemeDocumentSchema.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_PROJECT_SCHEME;
}

/** Элемент списка ожидаемых работ для вехи в окне маршрута проекта (#38 п.17). */
export const milestoneWaitingItemSchema = z.object({
  taskId: z.uuid().nullable(),
  title: z.string(),
  stageName: z.string(),
  folderId: z.uuid().nullable(),
  folderName: z.string().nullable(),
  cardId: schemeElementIdSchema,
});
export type MilestoneWaitingItem = z.infer<typeof milestoneWaitingItemSchema>;

/** Ответ `GET /projects/:id/scheme` — своя схема идущего проекта (#38 п.15). */
export const projectInstanceSchemeResponseSchema = z.object({
  projectId: z.uuid(),
  projectName: z.string(),
  typeId: z.uuid(),
  typeName: z.string(),
  currentStageId: z.uuid(),
  workflow: workflowDetailSchema,
  folderTree: projectFolderTreeSchema.nullable(),
  scheme: projectSchemeDocumentSchema,
  roles: projectTypeRolesSchema,
  /** Может ли текущий пользователь редактировать схему этого проекта (настройщик или РП). */
  canEdit: z.boolean(),
  /** Статусы проекта, которые уже пройдены (серые и недоступные для правки). */
  passedStageIds: z.array(z.uuid()),
  /** Карточки, сработавшие для всех существующих папок своей области (серые). */
  completedCardIds: z.array(schemeElementIdSchema),
  /** Карточки, которые хотя бы раз сработали (их нельзя удалить, только выключить). */
  firedCardIds: z.array(schemeElementIdSchema),
  /** Связи, которые хотя бы раз сработали (их нельзя удалить, только выключить). */
  firedEdgeIds: z.array(schemeElementIdSchema),
});
export type ProjectInstanceSchemeResponse = z.infer<typeof projectInstanceSchemeResponseSchema>;

/** Тело `PUT /projects/:id/scheme` — сохранение схемы идущего проекта с обязательной причиной. */
export const updateProjectInstanceSchemeBodySchema = z
  .object({
    reason: z
      .string()
      .trim()
      .min(PROJECT_SCHEME_LIMITS.reasonMin)
      .max(PROJECT_SCHEME_LIMITS.reasonMax),
    baseVersion: z.number().int().min(1).optional(),
    workflow: workflowDocumentSchema.optional(),
    folderTree: projectFolderTreeSchema.nullable().optional(),
    scheme: projectSchemeDocumentSchema,
  })
  .strict();
export type UpdateProjectInstanceSchemeBody = z.infer<typeof updateProjectInstanceSchemeBodySchema>;

/** Элемент превью стартовой работы на странице «Исполнители и сроки» (#38 п.16). */
export const startWorkPreviewItemSchema = z.object({
  cardId: schemeElementIdSchema,
  cardName: z.string(),
  taskTypeId: z.uuid(),
  taskTypeName: z.string(),
  title: z.string(),
  folderTempId: z.string().nullable(),
  folderNodeId: z.uuid().nullable(),
  folderName: z.string().nullable(),
  defaultAssignee: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  assigneeRequired: z.boolean(),
  roleName: z.string().nullable(),
  defaultDeadline: z.iso.datetime().nullable(),
  askDeadline: z.boolean(),
});
export type StartWorkPreviewItem = z.infer<typeof startWorkPreviewItemSchema>;

/** Запрос превью стартовых работ по выбранным папкам состава. */
export const previewStartWorksBodySchema = z
  .object({
    typeId: z.uuid(),
    projectId: z.uuid().optional(),
    customFields: z.record(z.string(), z.unknown()).optional(),
    folders: z.array(
      z.object({
        tempId: z.string().min(1).max(64),
        parentTempId: z.string().nullable().optional(),
        parentNodeId: z.uuid().nullable().optional(),
        treeNodeId: folderTreeNodeIdSchema,
        kindId: z.uuid(),
        name: z.string(),
        customFields: z.record(z.string(), z.unknown()).optional(),
      }),
    ),
  })
  .strict();
export type PreviewStartWorksBody = z.infer<typeof previewStartWorksBodySchema>;

/** Ответ превью стартовых работ. */
export const previewStartWorksResponseSchema = z.object({
  items: z.array(startWorkPreviewItemSchema),
});
export type PreviewStartWorksResponse = z.infer<typeof previewStartWorksResponseSchema>;
