import { z } from 'zod';

import { userRefSchema } from '../directory/user-ref.schema.js';
import { projectRefSchema } from '../projects/project.schemas.js';
import {
  KB_LIMITS,
  kbAccessLevelSchema,
  kbAccessModeSchema,
  kbAccessSubjectKindSchema,
  kbProjectEditModeSchema,
  kbReadOnlyReasonSchema,
  kbSpaceIconSchema,
  kbSpaceKindSchema,
  kbSpaceToneSchema,
} from './kb-primitives.schemas.js';

/**
 * Схемы баз знаний (`KbSpace`), правил доступа и связей с проектами (#1208, ADR-0059).
 */

/** Вычисленные сервером эффективные права текущего пользователя на базу знаний. */
export const kbSpaceAccessStateSchema = z.object({
  canRead: z.boolean(),
  canEdit: z.boolean(),
  canManage: z.boolean(),
  readOnlyReason: kbReadOnlyReasonSchema.nullable(),
});
export type KbSpaceAccessState = z.infer<typeof kbSpaceAccessStateSchema>;

/** Правило доступа корпоративной базы знаний (роль, подразделение или сотрудник). */
export const kbSpaceAccessRuleSchema = z.object({
  id: z.uuid(),
  subjectKind: kbAccessSubjectKindSchema,
  subjectId: z.uuid(),
  /** Человеческое название роли, подразделения или ФИО сотрудника (для UI). */
  subjectLabel: z.string(),
  level: kbAccessLevelSchema,
});
export type KbSpaceAccessRule = z.infer<typeof kbSpaceAccessRuleSchema>;

/** Входное правило доступа при сохранении матрицы доступа корпоративной базы. */
export const kbSpaceAccessRuleInputSchema = z.object({
  subjectKind: kbAccessSubjectKindSchema,
  subjectId: z.uuid(),
  level: kbAccessLevelSchema,
});
export type KbSpaceAccessRuleInput = z.infer<typeof kbSpaceAccessRuleInputSchema>;

/** Краткая карточка базы знаний в списке и переключателе. */
export const kbSpaceSummarySchema = z.object({
  id: z.uuid(),
  kind: kbSpaceKindSchema,
  projectId: z.uuid().nullable(),
  project: projectRefSchema.nullable(),
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  icon: kbSpaceIconSchema,
  tone: kbSpaceToneSchema,
  readMode: kbAccessModeSchema,
  editMode: kbAccessModeSchema,
  projectEditMode: kbProjectEditModeSchema,
  curator: userRefSchema.nullable(),
  pageCount: z.number().int().nonnegative(),
  /** Системная база (например «Руководство по Nodus»): обновляется при старте API, только чтение в UI (#1209). */
  isSystem: z.boolean().default(false),
  archivedAt: z.iso.datetime().nullable(),
  updatedAt: z.iso.datetime(),
  access: kbSpaceAccessStateSchema,
});
export type KbSpaceSummary = z.infer<typeof kbSpaceSummarySchema>;

/** Полная карточка базы знаний (включая правила доступа при `canManage`). */
export const kbSpaceDetailSchema = kbSpaceSummarySchema.extend({
  createdBy: userRefSchema.nullable(),
  createdAt: z.iso.datetime(),
  /** Заполнено для управляющих корпоративной базой; для остальных — пустой массив. */
  accessRules: z.array(kbSpaceAccessRuleSchema),
});
export type KbSpaceDetail = z.infer<typeof kbSpaceDetailSchema>;

/** Список баз знаний (`GET /api/v1/kb/spaces`). */
export const kbSpaceListResponseSchema = z.object({
  items: z.array(kbSpaceSummarySchema),
});
export type KbSpaceListResponse = z.infer<typeof kbSpaceListResponseSchema>;

/** Query-параметры списка баз знаний. */
export const listKbSpacesQuerySchema = z.object({
  kind: kbSpaceKindSchema.optional(),
  includeArchived: z
    .preprocess((value) => value === 'true' || value === true, z.boolean())
    .default(false),
});
export type ListKbSpacesQuery = z.infer<typeof listKbSpacesQuerySchema>;

/** Тело создания базы знаний (`POST /api/v1/kb/spaces`). */
export const createKbSpaceSchema = z
  .object({
    kind: kbSpaceKindSchema.default('corporate'),
    projectId: z.uuid().nullable().optional(),
    name: z.string().trim().min(1).max(KB_LIMITS.spaceNameMax).optional(),
    description: z.string().trim().max(KB_LIMITS.spaceDescriptionMax).default(''),
    icon: kbSpaceIconSchema.default('book-open'),
    tone: kbSpaceToneSchema.default(1),
    readMode: kbAccessModeSchema.default('all'),
    editMode: kbAccessModeSchema.default('restricted'),
    projectEditMode: kbProjectEditModeSchema.default('participants'),
    curatorId: z.uuid().nullable().optional(),
    accessRules: z
      .array(kbSpaceAccessRuleInputSchema)
      .max(KB_LIMITS.spaceMaxAccessRules)
      .optional(),
  })
  .superRefine((data, ctx) => {
    // Для корпоративной базы название обязательно; проектную можно создать без явного имени.
    if (data.kind === 'corporate' && !data.name) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'Corporate knowledge base requires a name',
      });
    }
    if (data.kind === 'project' && !data.projectId) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'Project knowledge base requires projectId',
      });
    }
    if (data.kind === 'corporate' && data.projectId) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'Corporate knowledge base cannot bind projectId',
      });
    }
    if (data.kind === 'corporate' && data.readMode === 'restricted' && data.editMode === 'all') {
      ctx.addIssue({
        code: 'custom',
        path: ['editMode'],
        message: 'Restricted knowledge base cannot allow editing for all employees',
      });
    }
  });
export type CreateKbSpaceInput = z.infer<typeof createKbSpaceSchema>;

/** Тело обновления реквизитов базы знаний (`PATCH /api/v1/kb/spaces/:spaceId`). */
export const updateKbSpaceSchema = z.object({
  name: z.string().trim().min(1).max(KB_LIMITS.spaceNameMax).optional(),
  description: z.string().trim().max(KB_LIMITS.spaceDescriptionMax).optional(),
  icon: kbSpaceIconSchema.optional(),
  tone: kbSpaceToneSchema.optional(),
  projectEditMode: kbProjectEditModeSchema.optional(),
  curatorId: z.uuid().nullable().optional(),
});
export type UpdateKbSpaceInput = z.infer<typeof updateKbSpaceSchema>;

/** Тело обновления прав доступа корпоративной базы (`PUT /api/v1/kb/spaces/:spaceId/access`). */
export const updateKbSpaceAccessSchema = z
  .object({
    readMode: kbAccessModeSchema,
    editMode: kbAccessModeSchema,
    rules: z.array(kbSpaceAccessRuleInputSchema).max(KB_LIMITS.spaceMaxAccessRules),
  })
  .superRefine((data, ctx) => {
    if (data.readMode === 'restricted' && data.editMode === 'all') {
      ctx.addIssue({
        code: 'custom',
        path: ['editMode'],
        message: 'Restricted knowledge base cannot allow editing for all employees',
      });
    }
  });
export type UpdateKbSpaceAccessInput = z.infer<typeof updateKbSpaceAccessSchema>;

/** Ответ вкладки «База знаний» проекта (`GET /api/v1/kb/projects/:projectId`). */
export const kbProjectKnowledgeSchema = z.object({
  projectId: z.uuid(),
  /** Может ли текущий пользователь создать проектную базу и подключать справочники. */
  canManageProjectKb: z.boolean(),
  /** Находится ли проект в архиве (заморозка редактирования). */
  projectArchived: z.boolean(),
  /** Собственная база знаний проекта (1-к-1) или null, если ещё не создана. */
  ownSpace: kbSpaceSummarySchema.nullable(),
  /** Подключённые корпоративные базы-ярлыки, видимые текущему пользователю. */
  linkedSpaces: z.array(kbSpaceSummarySchema),
});
export type KbProjectKnowledge = z.infer<typeof kbProjectKnowledgeSchema>;

/** Тело подключения корпоративной базы-ярлыка к проекту (`POST /api/v1/kb/projects/:projectId/links`). */
export const linkProjectSpaceSchema = z.object({
  spaceId: z.uuid(),
});
export type LinkProjectSpaceInput = z.infer<typeof linkProjectSpaceSchema>;
