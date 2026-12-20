import { z } from 'zod';

import { customFieldValuesInputSchema } from '../custom-fields/custom-field-values.js';
import {
  workflowDetailSchema,
  workflowDocumentSchema,
} from '../workflows/workflow-document.schemas.js';
import {
  FOLDER_TREE_LIMITS,
  projectCompositionFolderItemSchema,
  projectFolderTreeSchema,
  validateCompositionFolders,
} from './folder-tree.schemas.js';
import { projectTypeRolesSchema } from './project-roles.schemas.js';
import {
  PROJECT_SCHEME_LIMITS,
  projectSchemeDocumentSchema,
  schemeElementIdSchema,
} from './project-scheme.schemas.js';

/**
 * HTTP-контракты редактора схемы идущего проекта (`GET/PUT /projects/:id/scheme`)
 * и превью стартовых работ (`POST /projects/scheme/preview-start`, #38 п.15–17).
 * Вынесено из `project-scheme.schemas.ts` для соблюдения I5 (≤ 300 строк).
 */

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
    baseVersion: z.number().int().min(1).max(2_147_483_647).optional(),
    workflow: workflowDocumentSchema.optional(),
    folderTree: projectFolderTreeSchema.nullable().optional(),
    scheme: projectSchemeDocumentSchema,
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.workflow !== undefined && data.baseVersion === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseVersion'],
        message: 'baseVersion is required when updating workflow',
      });
    }
  });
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
    customFields: customFieldValuesInputSchema.optional(),
    folders: z.array(projectCompositionFolderItemSchema).max(FOLDER_TREE_LIMITS.compositionFolders),
  })
  .strict()
  .superRefine((data, ctx) => {
    const issue = validateCompositionFolders(data.folders);
    if (issue) {
      ctx.addIssue({ code: 'custom', path: ['folders'], message: issue });
    }
  });
export type PreviewStartWorksBody = z.infer<typeof previewStartWorksBodySchema>;

/** Ответ превью стартовых работ. */
export const previewStartWorksResponseSchema = z.object({
  items: z.array(startWorkPreviewItemSchema),
});
export type PreviewStartWorksResponse = z.infer<typeof previewStartWorksResponseSchema>;

/** Сводка ссылок схем на тип папки или тип задачи (защита удаления, #38 п.20). */
export const projectSchemeUsageResponseSchema = z.object({
  projectTypes: z.array(z.object({ id: z.uuid(), name: z.string() })),
  projects: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type ProjectSchemeUsageResponse = z.infer<typeof projectSchemeUsageResponseSchema>;
