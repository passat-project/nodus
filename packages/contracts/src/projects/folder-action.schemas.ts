import { z } from 'zod';

import { Permission } from '../auth/permission.js';
import { customFieldKeySchema } from '../custom-fields/custom-field-key.js';
import { customFieldValueSchema } from '../custom-fields/custom-field-values.js';
import { formulaNodeSchema } from '../custom-fields/formula.js';
import {
  conditionQuerySchema,
  DEFAULT_GATE_OVERRIDE,
  gateOverridePolicySchema,
} from '../workflows/condition-query.js';
import { stepInputDescriptorSchema } from '../workflows/task-template.schemas.js';
import { transitionFormSchema } from '../workflows/transition-form.schemas.js';
import { transitionDisplaySchema } from '../workflows/workflow-primitives.schemas.js';
import { workflowStepSchema } from '../workflows/workflow-steps.schemas.js';
import {
  executeActionBodySchema,
  transitionBlockReasonSchema,
  workflowValidatorDtoSchema,
} from '../workflows/workflow.schemas.js';
import { projectRoleSchema } from './project.schemas.js';

/**
 * Контракты действий типа папки без смены статуса (#865, ADR-0042, §11).
 * У папки нет статусов и маршрута: действие имеет решающих (`deciders`),
 * условия показа (`conditions`), проверки (`validators`), окно (`form`:
 * только `fields` и `comment`, без `time`) и шаги каталога (`steps`).
 */

export const FOLDER_ACTION_LIMITS = {
  perKind: 15,
  nameLength: 40,
  titleLength: 80,
  deciders: 10,
  conditions: 10,
  validators: 10,
  steps: 20,
  formFields: 20,
} as const;

/** Источник решающих действия папки («кто видит и может нажать»).
 *  Без ролей задачи (`assignee`/`creator`/`coexecutor` у папки нет). */
export const folderActionDeciderSchema = z.discriminatedUnion('kind', [
  /** Любой сотрудник, видящий проект. */
  z.object({ kind: z.literal('project_viewers') }),
  /** Роль участника проекта (`manager`, `assistant`, `member`). */
  z.object({ kind: z.literal('project_role'), role: projectRoleSchema }),
  /** Портальная роль из справочника ролей (ADR-0034). */
  z.object({ kind: z.literal('portal_role'), roleId: z.uuid() }),
  /** Системное право пользователя. */
  z.object({ kind: z.literal('permission'), permission: z.enum(Permission) }),
  /** Конкретные сотрудники. */
  z.object({ kind: z.literal('employees'), userIds: z.array(z.uuid()).min(1).max(50) }),
  /** Сотрудник из атрибута самой папки (`cf.<uuid>` типа `employee`). */
  z.object({ kind: z.literal('field'), field: customFieldKeySchema }),
]);
export type FolderActionDecider = z.infer<typeof folderActionDeciderSchema>;

/** Условие показа действия папки (общая выборка #635 или формула #632). */
export const folderActionConditionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('records'), query: conditionQuerySchema }),
  z.object({ kind: z.literal('formula'), formula: formulaNodeSchema }),
]);
export type FolderActionCondition = z.infer<typeof folderActionConditionSchema>;

/** Проверка (валидатор) перед выполнением действия папки. */
export const folderActionValidatorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('records'),
    title: z.string().trim().min(1).max(200),
    query: conditionQuerySchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
  z.object({
    kind: z.literal('formula'),
    title: z.string().trim().min(1).max(200),
    formula: formulaNodeSchema,
    override: gateOverridePolicySchema.default(DEFAULT_GATE_OVERRIDE),
  }),
]);
export type FolderActionValidator = z.infer<typeof folderActionValidatorSchema>;

/** Поле в окне действия папки (только атрибуты папки `cf.<uuid>`). */
export const folderActionFormFieldSchema = z.object({
  field: customFieldKeySchema,
  required: z.boolean().default(false),
});
export type FolderActionFormField = z.infer<typeof folderActionFormFieldSchema>;

/** Окно действия папки: только разделы `fields` и `comment` (без `time`). */
export const folderActionFormSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().trim().max(FOLDER_ACTION_LIMITS.titleLength).optional(),
  submitLabel: z.string().trim().max(FOLDER_ACTION_LIMITS.nameLength).optional(),
  fields: z.array(folderActionFormFieldSchema).max(FOLDER_ACTION_LIMITS.formFields).default([]),
  comment: z.enum(['hidden', 'optional', 'required']).default('hidden'),
  commentLabel: z.string().trim().max(FOLDER_ACTION_LIMITS.titleLength).optional(),
});
export type FolderActionForm = z.infer<typeof folderActionFormSchema>;

/** Правила действия папки. */
export const folderActionRulesSchema = z.object({
  deciders: z.array(folderActionDeciderSchema).max(FOLDER_ACTION_LIMITS.deciders).default([]),
  conditions: z.array(folderActionConditionSchema).max(FOLDER_ACTION_LIMITS.conditions).default([]),
  validators: z.array(folderActionValidatorSchema).max(FOLDER_ACTION_LIMITS.validators).default([]),
  steps: z.array(workflowStepSchema).max(FOLDER_ACTION_LIMITS.steps).default([]),
});
export type FolderActionRules = z.infer<typeof folderActionRulesSchema>;

/** Определение действия типа папки (хранится в `node_kinds.config.actions`). */
export const folderActionDefSchema = z.object({
  id: z.uuid(),
  name: z.string().trim().min(1).max(FOLDER_ACTION_LIMITS.nameLength),
  display: transitionDisplaySchema.default('button'),
  sortOrder: z.number().int().min(0).default(0),
  rules: folderActionRulesSchema.default({
    deciders: [],
    conditions: [],
    validators: [],
    steps: [],
  }),
  form: folderActionFormSchema.default({
    enabled: false,
    fields: [],
    comment: 'hidden',
  }),
});
export type FolderActionDef = z.infer<typeof folderActionDefSchema>;

/** Список действий типа папки без дублей id. */
export const folderActionListSchema = z
  .array(folderActionDefSchema)
  .max(FOLDER_ACTION_LIMITS.perKind)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, {
    message: 'duplicate action id',
  });

/** Доступное действие папки — ответ `GET /projects/:projectId/nodes/:nodeId/actions`.
 *  Совместим по структуре с `workflowActionSchema` для прямого переиспользования `TransitionWindow`. */
export const folderAvailableActionSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(FOLDER_ACTION_LIMITS.nameLength),
  display: transitionDisplaySchema,
  /** Подпись кнопки подтверждения в окне действия (если настроена, #557). */
  submitLabel: z.string().max(FOLDER_ACTION_LIMITS.nameLength).optional(),
  form: transitionFormSchema.nullable(),
  formPrefill: z.record(z.string(), customFieldValueSchema).optional(),
  stepInputs: z.array(stepInputDescriptorSchema).optional(),
  blockedBy: z.array(transitionBlockReasonSchema),
  validators: z.array(workflowValidatorDtoSchema),
  canOverride: z.boolean().default(false),
  adminBypass: z.boolean().optional(),
});
export type FolderAvailableAction = z.infer<typeof folderAvailableActionSchema>;

export const folderAvailableActionsResponseSchema = z.object({
  actions: z.array(folderAvailableActionSchema),
});
export type FolderAvailableActionsResponse = z.infer<typeof folderAvailableActionsResponseSchema>;

/** Тело запроса `POST /projects/:projectId/nodes/:nodeId/actions/:actionId/execute`. */
export const executeFolderActionBodySchema = executeActionBodySchema;
export type ExecuteFolderActionBody = z.infer<typeof executeFolderActionBodySchema>;
