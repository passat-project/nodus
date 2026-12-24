import { z } from 'zod';

import {
  dashboardCustomRangeSchema,
  dashboardScopeContextSchema,
} from '../home/dashboard-builder.schemas.js';
import {
  dashboardDocumentV2Schema,
  dashboardPeriodSchema,
  widgetIconSchema,
} from '../home/dashboard.schemas.js';
import { dashboardCrossFiltersSchema } from '../home/dashboard-query.schemas.js';

/**
 * Контракты модуля «Отчёты» (#1466, эпик #40): дерево папок, каталог отчётов,
 * шаблоны проектов/портфелей, шаринг (ACL), избранное, загрузка медиа и экспорт `.xlsx`.
 */

/** Вкладка-раздел хранения отчёта. */
export const reportSectionSchema = z.enum(['shared', 'personal', 'templates', 'project']);
export type ReportSection = z.infer<typeof reportSectionSchema>;

/** Разделы, имеющие собственное дерево папок в `/reports`. */
export const reportFolderSectionSchema = z.enum(['shared', 'personal', 'templates']);
export type ReportFolderSection = z.infer<typeof reportFolderSectionSchema>;

/** Рамка данных отчёта (компания / только мои данные / проект / портфель). */
export const reportScopeKindSchema = z.enum(['company', 'personal', 'project', 'portfolio']);
export type ReportScopeKind = z.infer<typeof reportScopeKindSchema>;

/** Тип субъекта правила шаринга отчёта. */
export const reportShareSubjectKindSchema = z.enum(['all', 'role', 'department', 'user']);
export type ReportShareSubjectKind = z.infer<typeof reportShareSubjectKindSchema>;

/** Уровень доступа правила шаринга (`view` или `edit`). */
export const reportShareLevelSchema = z.enum(['view', 'edit']);
export type ReportShareLevel = z.infer<typeof reportShareLevelSchema>;

/** Одно правило доступа к отчёту (`report_shares`). */
export const reportShareRuleSchema = z.object({
  subjectKind: reportShareSubjectKindSchema,
  /** `null` только для `subjectKind === 'all'`. */
  subjectId: z.uuid().nullable(),
  level: reportShareLevelSchema,
  /** Подпись субъекта для отображения в диалоге шаринга. */
  subjectLabel: z.string().optional(),
});
export type ReportShareRule = z.infer<typeof reportShareRuleSchema>;

/** Папка дерева отчётов. */
export const reportFolderSchema = z.object({
  id: z.uuid(),
  section: reportFolderSectionSchema,
  parentId: z.uuid().nullable(),
  name: z.string().trim().min(1).max(80),
  sortOrder: z.number().int(),
  canManage: z.boolean(),
});
export type ReportFolder = z.infer<typeof reportFolderSchema>;

/** Краткая карточка отчёта в дереве и пикерах. */
export const reportSummarySchema = z.object({
  id: z.uuid(),
  section: reportSectionSchema,
  scopeKind: reportScopeKindSchema,
  projectId: z.uuid().nullable(),
  portfolioId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  ownerId: z.uuid().nullable(),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(400).nullable(),
  icon: widgetIconSchema,
  isSystem: z.boolean(),
  isFavorite: z.boolean(),
  sharedWithMe: z.boolean(),
  canEdit: z.boolean(),
  canShare: z.boolean(),
  canDelete: z.boolean(),
  /** Число правил доступа к отчёту; передаётся только держателям права `canShare` (без утечки ACL, C6). */
  sharesCount: z.number().int().min(0).optional(),
  updatedAt: z.string(),
});
export type ReportSummary = z.infer<typeof reportSummarySchema>;

/** Полная карточка отчёта вместе с версионированным документом полотна v2. */
export const reportDetailSchema = reportSummarySchema.extend({
  revision: z.number().int().min(0),
  document: dashboardDocumentV2Schema,
  /** Карта подписанных URL (`fileId → /api/v1/files/:id/content?exp=...&sig=...`) для медиа-виджетов. */
  mediaUrls: z.record(z.string(), z.string()).optional(),
});
export type ReportDetail = z.infer<typeof reportDetailSchema>;

/** Дерево раздела «Отчёты» (`GET /reports/tree?section=...`). */
export const reportTreeResponseSchema = z.object({
  section: reportFolderSectionSchema,
  folders: z.array(reportFolderSchema),
  reports: z.array(reportSummarySchema),
  /** Вкладка «Мои отчёты»: избранные из любых доступных разделов. */
  favorites: z.array(reportSummarySchema),
  /** Вкладка «Мои отчёты»: личные отчёты коллег, которыми поделились со мной. */
  sharedWithMe: z.array(reportSummarySchema),
  canCreateFolder: z.boolean(),
  canCreateReport: z.boolean(),
});
export type ReportTreeResponse = z.infer<typeof reportTreeResponseSchema>;

/** Тело создания папки (`POST /reports/folders`). */
export const createReportFolderBodySchema = z.object({
  section: reportFolderSectionSchema,
  parentId: z.uuid().nullable().optional(),
  name: z.string().trim().min(1).max(80),
});
export type CreateReportFolderBody = z.infer<typeof createReportFolderBodySchema>;

/** Тело правки/переноса папки (`PATCH /reports/folders/:id`). */
export const updateReportFolderBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  parentId: z.uuid().nullable().optional(),
  sortOrder: z.number().int().min(0).max(2_147_483_647).optional(),
});
export type UpdateReportFolderBody = z.infer<typeof updateReportFolderBodySchema>;

/** Тело создания отчёта (`POST /reports`). */
export const createReportBodySchema = z
  .object({
    section: reportSectionSchema,
    scopeKind: reportScopeKindSchema.default('company'),
    projectId: z.uuid().nullable().optional(),
    portfolioId: z.uuid().nullable().optional(),
    folderId: z.uuid().nullable().optional(),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).nullable().optional(),
    icon: widgetIconSchema.default('chart'),
    /** ID отчёта-образца или шаблона для копирования раскладки и медиа. */
    sourceReportId: z.uuid().optional(),
    /** Скопировать текущую Главную страницу компании в новый отчёт. */
    copyFromHome: z.boolean().optional(),
    /** Для `section === 'shared'`: сразу открыть просмотр всей компании. */
    visibleToAll: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.section === 'project') {
      if (!data.projectId) {
        ctx.addIssue({
          code: 'custom',
          path: ['projectId'],
          message: 'projectId is required when section is project',
        });
      }
      if (data.scopeKind !== 'project') {
        ctx.addIssue({
          code: 'custom',
          path: ['scopeKind'],
          message: 'scopeKind must be project when section is project',
        });
      }
    } else if (data.projectId) {
      ctx.addIssue({
        code: 'custom',
        path: ['projectId'],
        message: 'projectId is only allowed when section is project',
      });
    }
  });
export type CreateReportBody = z.infer<typeof createReportBodySchema>;

/** Тело правки метаданных отчёта (`PATCH /reports/:id`). */
export const updateReportBodySchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  icon: widgetIconSchema.optional(),
  folderId: z.uuid().nullable().optional(),
  portfolioId: z.uuid().nullable().optional(),
});
export type UpdateReportBody = z.infer<typeof updateReportBodySchema>;

/** Тело обновления правил шаринга (`PUT /reports/:id/shares`). */
export const updateReportSharesBodySchema = z.object({
  rules: z
    .array(
      z
        .object({
          subjectKind: reportShareSubjectKindSchema,
          subjectId: z.uuid().nullable(),
          level: reportShareLevelSchema,
        })
        .superRefine((rule, ctx) => {
          if (rule.subjectKind === 'all' && rule.subjectId !== null) {
            ctx.addIssue({
              code: 'custom',
              path: ['subjectId'],
              message: 'subjectId must be null when subjectKind is all',
            });
          }
          if (rule.subjectKind !== 'all' && rule.subjectId === null) {
            ctx.addIssue({
              code: 'custom',
              path: ['subjectId'],
              message: 'subjectId is required for role, department and user shares',
            });
          }
        }),
    )
    .max(100),
});
export type UpdateReportSharesBody = z.infer<typeof updateReportSharesBodySchema>;

/** Ответ `GET /reports/:id/shares`. */
export const reportSharesResponseSchema = z.object({
  reportId: z.uuid(),
  rules: z.array(reportShareRuleSchema),
});
export type ReportSharesResponse = z.infer<typeof reportSharesResponseSchema>;

/** Ответ `GET /reports/:id/usage` — где закреплён шаблон отчёта. */
export const reportUsageResponseSchema = z.object({
  reportId: z.uuid(),
  projectTypes: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type ReportUsageResponse = z.infer<typeof reportUsageResponseSchema>;

/** Тело запроса экспорта отчёта или одного виджета в `.xlsx`. */
export const exportReportBodySchema = z.object({
  widgetId: z.string().min(1).max(64).optional(),
  period: dashboardPeriodSchema.optional(),
  customRange: dashboardCustomRangeSchema.optional(),
  filters: dashboardCrossFiltersSchema.optional(),
  scopeContext: dashboardScopeContextSchema.optional(),
});
export type ExportReportBody = z.infer<typeof exportReportBodySchema>;

/** Ответ загрузки изображения для медиа-виджета (`POST /home/media`, `POST /reports/:id/media`). */
export const reportMediaUploadResponseSchema = z.object({
  fileId: z.uuid(),
  url: z.string().min(1),
  name: z.string().min(1),
  mime: z.string().min(1),
  size: z.number().int().min(1),
});
export type ReportMediaUploadResponse = z.infer<typeof reportMediaUploadResponseSchema>;

/** Лимиты модуля отчётов. */
export const REPORT_LIMITS = {
  folderMaxDepth: 5,
  maxWidgetsPerPage: 40,
  maxPagesPerDocument: 10,
  maxGlobalFilters: 8,
  maxMediaItemsPerWidget: 24,
  maxMediaFilesPerDashboard: 100,
  mediaMaxFileBytes: 15 * 1024 * 1024,
} as const;
