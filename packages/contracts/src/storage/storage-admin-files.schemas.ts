import { z } from 'zod';

import { cursorQuerySchema, paginatedSchema } from '../pagination/paginated.schema.js';
import {
  storageDeleteReasonSchema,
  storageFileCategorySchema,
  storageOwnerRefSchema,
  storageSourceSchema,
} from './storage-admin-base.schemas.js';

/**
 * Контракты реестра физических файлов, списка привязок, 30-дневной корзины,
 * безопасной уборки и массовых операций админки «Хранилище» (#1238, #1504).
 */

/**
 * Строка реестра активных файлов (`GET /api/v1/admin/storage/files`, 1 строка = 1 физический файл на диске).
 * Намеренно не содержит `url`, `thumbnailUrl`, `pdfUrl` (приватность В1).
 */
export const storageFileRowSchema = z.object({
  /** ID представительного файла (самого раннего по дате загрузки) для открытия списка привязок. */
  id: z.uuid(),
  name: z.string().min(1),
  extension: z.string().max(32),
  mime: z.string().min(1),
  category: storageFileCategorySchema,
  size: z.number().int().nonnegative(),
  versionsBytes: z.number().int().nonnegative(),
  derivativesBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  versionCount: z.number().int().min(1),
  /** Основной (первый) источник файла для обратной совместимости и сортировки. */
  source: storageSourceSchema,
  /** Уникальные источники (разделы портала), в которых используется физический файл. */
  sources: z.array(storageSourceSchema).min(1),
  /** Краткое название контекста (показывается, когда у файла ровно одна привязка). */
  contextLabel: z.string().nullable(),
  /** Первый загрузивший (для обратной совместимости); в UI при `owners.length > 1` отображается склейка аватарок. */
  owner: storageOwnerRefSchema,
  /** Все уникальные сотрудники, прикрепившие этот файл в видимых местах (без выделения «главного»). */
  owners: z.array(storageOwnerRefSchema).min(1),
  /** Дата самой первой загрузки файла в портал. */
  createdAt: z.iso.datetime(),
  /** Заблокирован от удаления (хотя бы одна видимая привязка — официальное зарегистрированное письмо). */
  locked: z.boolean(),
  /** Сколько видимых активных привязок (мест в портале) ссылается на этот физический файл. */
  copyCount: z.number().int().min(1),
});
export type StorageFileRow = z.infer<typeof storageFileRowSchema>;

/** Конкретная привязка физического файла в портале (`GET /api/v1/admin/storage/files/:id/usages`). */
export const storageFileUsageSchema = z.object({
  id: z.uuid(),
  /** Имя файла, под которым он был загружен именно в этом месте. */
  name: z.string().min(1),
  source: storageSourceSchema,
  contextLabel: z.string().nullable(),
  owner: storageOwnerRefSchema,
  createdAt: z.iso.datetime(),
  locked: z.boolean(),
  versionCount: z.number().int().min(1),
});
export type StorageFileUsage = z.infer<typeof storageFileUsageSchema>;

/** Ответ списка всех видимых привязок физического файла (`GET /api/v1/admin/storage/files/:id/usages`). */
export const storageFileUsagesResponseSchema = z.object({
  items: z.array(storageFileUsageSchema),
  totalCount: z.number().int().nonnegative(),
});
export type StorageFileUsagesResponse = z.infer<typeof storageFileUsagesResponseSchema>;

/** Допустимые направления сортировки реестра файлов. */
export const storageFilesSortSchema = z.enum([
  'totalBytes:desc',
  'totalBytes:asc',
  'createdAt:desc',
  'createdAt:asc',
  'name:asc',
  'name:desc',
]);
export type StorageFilesSort = z.infer<typeof storageFilesSortSchema>;

/** Query-параметры `GET /api/v1/admin/storage/files`. */
export const storageFilesQuerySchema = cursorQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  ownerId: z.uuid().optional(),
  source: storageSourceSchema.optional(),
  category: storageFileCategorySchema.optional(),
  minBytes: z.coerce.number().int().nonnegative().optional(),
  olderDays: z.coerce.number().int().positive().max(3650).optional(),
  sort: storageFilesSortSchema.default('totalBytes:desc'),
});
export type StorageFilesQuery = z.infer<typeof storageFilesQuerySchema>;

export const storageFilesResponseSchema = paginatedSchema(storageFileRowSchema).extend({
  totalCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});
export type StorageFilesResponse = z.infer<typeof storageFilesResponseSchema>;

/** Строка 30-дневной корзины (`GET /api/v1/admin/storage/trash`, 1 строка = 1 физический файл). */
export const storageTrashRowSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  extension: z.string().max(32),
  mime: z.string().min(1),
  category: storageFileCategorySchema,
  size: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  source: storageSourceSchema,
  sources: z.array(storageSourceSchema).min(1),
  contextLabel: z.string().nullable(),
  owner: storageOwnerRefSchema,
  owners: z.array(storageOwnerRefSchema).min(1),
  deletedAt: z.iso.datetime(),
  deletedByName: z.string().nullable(),
  deletedReason: storageDeleteReasonSchema,
  expiresAt: z.iso.datetime(),
  daysLeft: z.number().int().min(0).max(30),
  /** Количество удалённых привязок этого физического файла в корзине. */
  copyCount: z.number().int().min(1),
  /** Сколько видимых активных копий этого же файла всё ещё осталось в портале. */
  activeCopiesCount: z.number().int().nonnegative(),
});
export type StorageTrashRow = z.infer<typeof storageTrashRowSchema>;

export const storageTrashQuerySchema = cursorQuerySchema.extend({
  q: z.string().trim().max(200).optional(),
  reason: storageDeleteReasonSchema.optional(),
  sort: z.enum(['deletedAt:desc', 'deletedAt:asc', 'totalBytes:desc']).default('deletedAt:desc'),
});
export type StorageTrashQuery = z.infer<typeof storageTrashQuerySchema>;

export const storageTrashResponseSchema = paginatedSchema(storageTrashRowSchema).extend({
  totalCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});
export type StorageTrashResponse = z.infer<typeof storageTrashResponseSchema>;

/** Блок потенциала одной безопасной уборки. */
export const storageCleanupBucketSchema = z.object({
  count: z.number().int().nonnegative(),
  bytes: z.number().int().nonnegative(),
});
export type StorageCleanupBucket = z.infer<typeof storageCleanupBucketSchema>;

/** Результат сверки бакета SILO с БД. */
export const storageS3ScanResultSchema = z.object({
  scannedAt: z.iso.datetime(),
  scannedObjects: z.number().int().nonnegative(),
  orphanCount: z.number().int().nonnegative(),
  orphanBytes: z.number().int().nonnegative(),
});
export type StorageS3ScanResult = z.infer<typeof storageS3ScanResultSchema>;

/** Сводка раздела «Уборка» (`GET /api/v1/admin/storage/cleanup/summary`). */
export const storageCleanupSummarySchema = z.object({
  oldVersions: storageCleanupBucketSchema,
  unclaimedAndExports: storageCleanupBucketSchema,
  staleAvatarsAndPreviews: storageCleanupBucketSchema,
  s3Orphans: storageS3ScanResultSchema.nullable(),
});
export type StorageCleanupSummary = z.infer<typeof storageCleanupSummarySchema>;

/** Тело массовых операций с файлами (в корзину / восстановить / удалить навсегда). */
export const storageFileIdsBodySchema = z.object({
  ids: z.array(z.uuid()).min(1).max(200),
  /** При `true` операция применяется ко всем видимым привязкам тех же физических файлов (CAS-блобов). */
  includeAllCopies: z.boolean().optional(),
});
export type StorageFileIdsBody = z.infer<typeof storageFileIdsBodySchema>;

/** Результат операции очистки/перемещения/восстановления. */
export const storageMutationResultSchema = z.object({
  affectedCount: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
});
export type StorageMutationResult = z.infer<typeof storageMutationResultSchema>;

/** Тело запроса мягкого уведомления сотрудника о большом объёме вложений. */
export const storageNotifyUserBodySchema = z.object({
  userId: z.uuid(),
  note: z.string().trim().max(300).optional(),
});
export type StorageNotifyUserBody = z.infer<typeof storageNotifyUserBodySchema>;

/** Ответ ручной пересборки индекса принадлежности файлов (`POST /admin/storage/reindex`). */
export const storageReindexResponseSchema = z.object({
  indexedCount: z.number().int().nonnegative(),
  indexedAt: z.iso.datetime(),
});
export type StorageReindexResponse = z.infer<typeof storageReindexResponseSchema>;

/** Ответ отправки мягкого уведомления сотруднику (`POST /admin/storage/notify-user`). */
export const storageNotifyUserResponseSchema = z.object({ sent: z.literal(true) });
export type StorageNotifyUserResponse = z.infer<typeof storageNotifyUserResponseSchema>;

/** Максимальный размер пачки ID для одной операции очистки. */
export const STORAGE_BULK_MAX_IDS = 200;

/** Срок хранения файлов в единой корзине (дней). */
export const STORAGE_TRASH_RETENTION_DAYS = 30;
