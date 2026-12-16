import { z } from 'zod';

import { pinnedCardTabsSchema } from '../views/card-tabs.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { processTypeIconSchema } from '../workflows/process-type.schemas.js';
import { automationViaSchema } from '../workflows/automation-via.schemas.js';
import {
  projectColorSchema,
  projectParticipantSourceSchema,
  projectStatusSchema,
  projectVisibilitySchema,
} from './project-primitives.schemas.js';
import { projectTypeFormSchema } from './project-type-form.schemas.js';
import { projectFolderTreeSchema } from './folder-tree.schemas.js';
import { projectTypeRolesSchema } from './project-roles.schemas.js';
import { projectSchemeDocumentSchema } from './project-scheme.schemas.js';

/**
 * Схемы истории, типов проектов и портфелей модуля `projects` (#52, #559, #856).
 * Вынесено из `project.schemas.ts` (I5, max-lines); реэкспортируется оттуда же.
 */

export const projectHistoryKindSchema = z.enum([
  'created',
  'updated',
  'status_changed',
  'participants_changed',
  'stage_changed',
  'action_pressed',
  'archived',
  'unarchived',
  'node_action',
  'scheme_updated',
  'composition_created',
  'scheme_triggered',
]);
export type ProjectHistoryKind = z.infer<typeof projectHistoryKindSchema>;

/** Действие строки состава в истории (#699): добавлен, снят, смена роли. */
export const projectHistoryMemberActionSchema = z.enum(['added', 'removed', 'role_changed']);
export type ProjectHistoryMemberAction = z.infer<typeof projectHistoryMemberActionSchema>;

/** Кто и что: действие над участием сотрудника с его ролью до/после. */
export const projectHistoryMemberSchema = z.object({
  user: userRefSchema,
  action: projectHistoryMemberActionSchema,
  from: projectParticipantSourceSchema.nullable(),
  to: projectParticipantSourceSchema.nullable(),
});
export type ProjectHistoryMember = z.infer<typeof projectHistoryMemberSchema>;

/** Видимая причина изменения состава (`participants_changed`). */
export const projectHistoryParticipantsReasonSchema = z.enum([
  'manual',
  'join',
  'leave',
  'visibility',
]);
export type ProjectHistoryParticipantsReason = z.infer<
  typeof projectHistoryParticipantsReasonSchema
>;

/** Элемент ленты вкладки «История» проекта (#699, #865, #856). */
export const projectHistoryEntrySchema = z.object({
  id: z.uuid(),
  kind: projectHistoryKindSchema,
  actor: userRefSchema.nullable(),
  createdAt: z.iso.datetime(),
  fields: z.array(z.string()),
  status: projectStatusSchema.nullable(),
  users: z.array(userRefSchema),
  members: z.array(projectHistoryMemberSchema),
  reason: projectHistoryParticipantsReasonSchema.nullable(),
  visibility: projectVisibilitySchema.nullable(),
  automatic: z.boolean(),
  name: z.string().nullable(),
  nodeId: z.uuid().nullable().optional(),
  nodeName: z.string().nullable().optional(),
  actionName: z.string().nullable().optional(),
  fromStageName: z.string().nullable().optional(),
  toStageName: z.string().nullable().optional(),
  transitionName: z.string().nullable().optional(),
  comment: z.string().nullable().optional(),
  overrideReason: z.string().nullable().optional(),
  overriddenGates: z.array(z.string()).optional(),
  adminBypass: z.boolean().optional(),
  via: automationViaSchema.nullable().optional(),
  /** Причина изменения схемы проекта (#38 п.15). */
  schemeReason: z.string().nullable().optional(),
  /** Краткая сводка изменения или срабатывания схемы (#38, #468). */
  schemeSummary: z.string().nullable().optional(),
  /** Количество папок, созданных стартовой формой (#468). */
  foldersCreated: z.number().int().min(0).optional(),
});
export type ProjectHistoryEntry = z.infer<typeof projectHistoryEntrySchema>;

/** Тип проекта («Автоматизация», право `project.setup.manage`). */
export const projectTypeSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  workflowId: z.uuid(),
  icon: processTypeIconSchema,
  color: projectColorSchema,
  form: projectTypeFormSchema,
  kindIds: z.array(z.uuid()).max(50).nullable(),
  /** Дерево папок типа проекта (#468, ADR-0065 п.1-2); null — свободный порядок. */
  folderTree: projectFolderTreeSchema.nullable().optional(),
  /** Именованные роли типа проекта (#38 п.13, ADR-0065 п.10). */
  roles: projectTypeRolesSchema.optional(),
  /** Схема работ типа проекта (#38, ADR-0065 п.4-8). */
  scheme: projectSchemeDocumentSchema.optional(),
  defaultTabs: pinnedCardTabsSchema.optional(),
  /** Количество видимых актёру неархивных проектов этого типа (#1616). */
  projectsCount: z.number().int().min(0).optional(),
  archivedAt: z.iso.datetime().nullable(),
});
export type ProjectType = z.infer<typeof projectTypeSchema>;

/** Основа при создании типа проекта (#857): копия живого типа или «с нуля». */
export const projectTypeBaseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('copy'), typeId: z.uuid() }),
  z.object({ kind: z.literal('simple') }),
]);
export type ProjectTypeBase = z.infer<typeof projectTypeBaseSchema>;

export const projectTypeCreateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    icon: processTypeIconSchema.optional(),
    color: projectColorSchema.optional(),
    form: projectTypeFormSchema.optional(),
    base: projectTypeBaseSchema.optional(),
  })
  .refine((v) => !(v.base?.kind === 'copy' && v.form !== undefined), {
    message: 'form is copied from the base type',
  });
export type ProjectTypeCreateBody = z.infer<typeof projectTypeCreateBodySchema>;

export const projectTypeUpdateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    icon: processTypeIconSchema.optional(),
    color: projectColorSchema.optional(),
    form: projectTypeFormSchema.optional(),
    kindIds: z.array(z.uuid()).max(50).nullable().optional(),
    folderTree: projectFolderTreeSchema.nullable().optional(),
    scheme: projectSchemeDocumentSchema.optional(),
    defaultTabs: pinnedCardTabsSchema.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type ProjectTypeUpdateBody = z.infer<typeof projectTypeUpdateBodySchema>;

/** Портфель — папка журнала проектов (плоский список без архива). */
export const projectGroupSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
});
export type ProjectGroup = z.infer<typeof projectGroupSchema>;

export const projectGroupCreateBodySchema = z.object({
  name: z.string().trim().min(1).max(120),
});
export type ProjectGroupCreateBody = z.infer<typeof projectGroupCreateBodySchema>;

export const projectGroupUpdateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'empty update' });
export type ProjectGroupUpdateBody = z.infer<typeof projectGroupUpdateBodySchema>;

/** Счётчики папки-портфеля в журнале (#559). */
export const projectPortfolioCountSchema = z.object({
  portfolioId: z.uuid().nullable(),
  active: z.number().int().min(0),
  completed: z.number().int().min(0),
  archived: z.number().int().min(0),
});
export type ProjectPortfolioCount = z.infer<typeof projectPortfolioCountSchema>;

/** Режим счётчиков папок (#559): «все» или «мои». */
export const projectPortfolioCountsQuerySchema = z.object({
  scope: z.enum(['all', 'mine']).default('all'),
});
export type ProjectPortfolioCountsQuery = z.infer<typeof projectPortfolioCountsQuerySchema>;
