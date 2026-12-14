import { z } from 'zod';

import { cursorQuerySchema, paginatedSchema } from '../pagination/paginated.schema.js';

/**
 * Контракты раздела «Настройки портала → Хранилище» (#1238):
 * аналитика диска сервера, файлового хранилища SILO, групп таблиц PostgreSQL,
 * статусов бэкапов, рейтингов сотрудников, реестра файлов, 30-дневной корзины
 * и безопасной 1-кликовой уборки.
 *
 * Приватность (вердикт владельца 12.12.2026): строки реестра файлов и корзины
 * конструктивно НЕ содержат подписанных ссылок контента (`url`/`thumbnailUrl`/
 * `pdfUrl`) — администратор видит только метаданные и управляет жизненным циклом.
 */

/** Источник (раздел портала), к которому привязан файл. */
export const storageSourceSchema = z.enum([
  'direct_chat',
  'group_chat',
  'task',
  'project',
  'letter',
  'letter_chat',
  'kb',
  'report',
  'avatar',
  'sticker',
  'link_preview',
  'export',
  'orphan',
]);
export type StorageSource = z.infer<typeof storageSourceSchema>;

/** Категория файла по MIME и расширению для аналитики и фильтров. */
export const storageFileCategorySchema = z.enum([
  'video',
  'pdf_cad',
  'image',
  'office',
  'audio',
  'archive',
  'other',
]);
export type StorageFileCategory = z.infer<typeof storageFileCategorySchema>;

/** Причина попадания файла в единую 30-дневную корзину. */
export const storageDeleteReasonSchema = z.enum([
  'admin_cleanup',
  'chat_message_deleted',
  'attachment_detached',
  'avatar_replaced',
  'export_expired',
  'link_preview_expired',
]);
export type StorageDeleteReason = z.infer<typeof storageDeleteReasonSchema>;

/** Группы таблиц PostgreSQL для наглядного распределения веса БД. */
export const storageDbGroupKeySchema = z.enum([
  'search',
  'ocr',
  'chat',
  'tasks_projects',
  'correspondence',
  'system',
]);
export type StorageDbGroupKey = z.infer<typeof storageDbGroupKeySchema>;

/** Краткая карточка владельца файла в таблицах «Хранилища». */
export const storageOwnerRefSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  departmentName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export type StorageOwnerRef = z.infer<typeof storageOwnerRefSchema>;

/** Метрики физического диска сервера (SSD). */
export const storageDiskStatsSchema = z.object({
  available: z.boolean(),
  totalBytes: z.number().int().nonnegative(),
  usedBytes: z.number().int().nonnegative(),
  freeBytes: z.number().int().nonnegative(),
  usedPercent: z.number().min(0).max(100),
  mountPath: z.string(),
});
export type StorageDiskStats = z.infer<typeof storageDiskStatsSchema>;

/** Метрики объектного файлового хранилища (SILO, #1238 + CAS #1504). */
export const storageSiloStatsSchema = z.object({
  /** Реальный физический объём на диске SILO (уникальные активные CAS-блобы + legacy-объекты). */
  totalBytes: z.number().int().nonnegative(),
  /** Логический объём всех ссылок без учёта дедупликации (активные + версии + производные + корзина). */
  logicalBytes: z.number().int().nonnegative(),
  /** Объём места, сэкономленный на диске благодаря контентной дедупликации (`logicalBytes - totalBytes`). */
  savedBytes: z.number().int().nonnegative(),
  /** Доля экономии от логического объёма (0..100%). */
  savedPercent: z.number().min(0).max(100),
  /** Количество уникальных физических CAS-блобов (`file_blobs`, state='active'). */
  uniqueBlobsCount: z.number().int().nonnegative(),
  /** Реальный физический объём корзины, который освободится при её очистке (без общих с активными файлами). */
  reclaimableTrashBytes: z.number().int().nonnegative(),
  /** Текущие версии живых пользовательских файлов (логический вес). */
  activeBytes: z.number().int().nonnegative(),
  /** Исторические промежуточные версии ONLYOFFICE (version < текущей). */
  versionsBytes: z.number().int().nonnegative(),
  /** Служебные производные (PDF-копии Gotenberg + WebP-превью). */
  derivativesBytes: z.number().int().nonnegative(),
  /** Логический объём файлов в 30-дневной корзине (оригиналы + версии + дериваты). */
  trashBytes: z.number().int().nonnegative(),
  /** Объём неиспользуемых файлов и кандидатов безопасной уборки. */
  unusedBytes: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  trashCount: z.number().int().nonnegative(),
  oldVersionsCount: z.number().int().nonnegative(),
});
export type StorageSiloStats = z.infer<typeof storageSiloStatsSchema>;

/** Группа таблиц PostgreSQL в разбивке БД. */
export const storageDbGroupSchema = z.object({
  key: storageDbGroupKeySchema,
  bytes: z.number().int().nonnegative(),
  sharePercent: z.number().min(0).max(100),
  tablesCount: z.number().int().nonnegative(),
});
export type StorageDbGroup = z.infer<typeof storageDbGroupSchema>;

/** Сводка базы данных PostgreSQL. */
export const storageDatabaseStatsSchema = z.object({
  totalBytes: z.number().int().nonnegative(),
  groups: z.array(storageDbGroupSchema),
});
export type StorageDatabaseStats = z.infer<typeof storageDatabaseStatsSchema>;

/** Статус резервного копирования прода (`prod-backup.mjs`, опционально). */
export const storageBackupStatsSchema = z.object({
  lastDailyAt: z.iso.datetime().nullable(),
  lastDailyOk: z.boolean(),
  lastVerifyAt: z.iso.datetime().nullable(),
  lastVerifyOk: z.boolean(),
  lastSizeBytes: z.number().int().nonnegative().nullable(),
});
export type StorageBackupStats = z.infer<typeof storageBackupStatsSchema>;

/** Бакет графика по источнику файлов. */
export const storageSourceBucketSchema = z.object({
  source: storageSourceSchema,
  bytes: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
});
export type StorageSourceBucket = z.infer<typeof storageSourceBucketSchema>;

/** Бакет графика по типу файлов. */
export const storageCategoryBucketSchema = z.object({
  category: storageFileCategorySchema,
  bytes: z.number().int().nonnegative(),
  count: z.number().int().nonnegative(),
});
export type StorageCategoryBucket = z.infer<typeof storageCategoryBucketSchema>;

/** Точка графика помесячного роста хранилища (YYYY-MM). */
export const storageMonthlyPointSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  addedBytes: z.number().int().nonnegative(),
  cumulativeBytes: z.number().int().nonnegative(),
  filesCount: z.number().int().nonnegative(),
});
export type StorageMonthlyPoint = z.infer<typeof storageMonthlyPointSchema>;

/** Элемент мини-рейтинга топ сотрудников на обзорном дашборде. */
export const storageTopUserSchema = z.object({
  userId: z.uuid(),
  displayName: z.string().min(1),
  departmentName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  totalBytes: z.number().int().nonnegative(),
  directBytes: z.number().int().nonnegative(),
  filesCount: z.number().int().nonnegative(),
});
export type StorageTopUser = z.infer<typeof storageTopUserSchema>;

/** Полный ответ `GET /api/v1/admin/storage/overview`. */
export const storageOverviewResponseSchema = z.object({
  disk: storageDiskStatsSchema,
  silo: storageSiloStatsSchema,
  database: storageDatabaseStatsSchema,
  backup: storageBackupStatsSchema.nullable(),
  bySource: z.array(storageSourceBucketSchema),
  byCategory: z.array(storageCategoryBucketSchema),
  monthlyGrowth: z.array(storageMonthlyPointSchema),
  topUsers: z.array(storageTopUserSchema),
  indexedAt: z.iso.datetime().nullable(),
});
export type StorageOverviewResponse = z.infer<typeof storageOverviewResponseSchema>;

/** Строка таблицы «По сотрудникам» (`GET /api/v1/admin/storage/users`). */
export const storageUserRowSchema = z.object({
  userId: z.uuid(),
  displayName: z.string().min(1),
  departmentName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  filesCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  sharePercent: z.number().min(0).max(100),
  /** Вложения личных чатов и «Избранного». */
  directBytes: z.number().int().nonnegative(),
  /** Вложения групповых чатов, задач и проектов. */
  workChatsBytes: z.number().int().nonnegative(),
  /** Вложения официальных писем, чатов писем и Базы знаний. */
  docsBytes: z.number().int().nonnegative(),
  largestFileBytes: z.number().int().nonnegative(),
  largestFileName: z.string().nullable(),
  lastUploadAt: z.iso.datetime().nullable(),
});
export type StorageUserRow = z.infer<typeof storageUserRowSchema>;

/** Параметры сортировки таблицы сотрудников. */
export const storageUsersSortSchema = z.enum([
  'totalBytes:desc',
  'totalBytes:asc',
  'directBytes:desc',
  'directBytes:asc',
  'filesCount:desc',
  'filesCount:asc',
  'largestFileBytes:desc',
  'lastUploadAt:desc',
]);
export type StorageUsersSort = z.infer<typeof storageUsersSortSchema>;

/** Query-параметры `GET /api/v1/admin/storage/users`. */
export const storageUsersQuerySchema = cursorQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  sort: storageUsersSortSchema.default('totalBytes:desc'),
  directOnly: z.coerce.boolean().optional(),
});
export type StorageUsersQuery = z.infer<typeof storageUsersQuerySchema>;

export const storageUsersResponseSchema = paginatedSchema(storageUserRowSchema).extend({
  totalCount: z.number().int().nonnegative(),
});
export type StorageUsersResponse = z.infer<typeof storageUsersResponseSchema>;

/**
 * Строка реестра активных файлов (`GET /api/v1/admin/storage/files`).
 * Намеренно не содержит `url`, `thumbnailUrl`, `pdfUrl` (приватность В1).
 */
export const storageFileRowSchema = z.object({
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
  source: storageSourceSchema,
  /** Краткое название контекста (для личных чатов строго «Личный чат» / «Избранное»). */
  contextLabel: z.string().nullable(),
  owner: storageOwnerRefSchema,
  createdAt: z.iso.datetime(),
  /** Заблокирован от удаления (официальный документ зарегистрированного письма). */
  locked: z.boolean(),
  /** Дубликат по содержимому (CAS) или кандидат по имени/размеру (для legacy). */
  isDuplicateCandidate: z.boolean(),
  /** Сколько видимых активных файлов разделяют тот же физический CAS-блоб (1 — уникальный/legacy). */
  sharedCopiesCount: z.number().int().min(1),
});
export type StorageFileRow = z.infer<typeof storageFileRowSchema>;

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
  duplicatesOnly: z.coerce.boolean().optional(),
  sort: storageFilesSortSchema.default('totalBytes:desc'),
});
export type StorageFilesQuery = z.infer<typeof storageFilesQuerySchema>;

export const storageFilesResponseSchema = paginatedSchema(storageFileRowSchema).extend({
  totalCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});
export type StorageFilesResponse = z.infer<typeof storageFilesResponseSchema>;

/** Строка 30-дневной корзины (`GET /api/v1/admin/storage/trash`). */
export const storageTrashRowSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1),
  extension: z.string().max(32),
  mime: z.string().min(1),
  category: storageFileCategorySchema,
  size: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  source: storageSourceSchema,
  contextLabel: z.string().nullable(),
  owner: storageOwnerRefSchema,
  deletedAt: z.iso.datetime(),
  deletedByName: z.string().nullable(),
  deletedReason: storageDeleteReasonSchema,
  expiresAt: z.iso.datetime(),
  daysLeft: z.number().int().min(0).max(30),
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
