import { z } from 'zod';

import { cursorQuerySchema, paginatedSchema } from '../pagination/paginated.schema.js';
import {
  storageDbGroupKeySchema,
  storageDiskKindSchema,
  storageFileCategorySchema,
  storageSourceSchema,
} from './storage-admin-base.schemas.js';

export * from './storage-admin-base.schemas.js';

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

/** Состояние одного физического накопителя сервера по данным S.M.A.R.T. (#1609). */
export const storageDiskHealthItemSchema = z.object({
  /** Короткое системное имя устройства (`nvme0`, `sda`). */
  device: z.string().min(1).max(64),
  /** Тип накопителя для короткой метки (`NVMe`, `SSD`, `SAS`, `HDD`). */
  kind: storageDiskKindSchema,
  /** Короткое отображаемое имя накопителя (`NVMe`, `NVMe 1`, `SSD`, `SAS`, `HDD`). */
  label: z.string().min(1).max(32),
  /** Модель накопителя (например `KINGSTON SKC3000S512G`). */
  model: z.string().min(1).max(120),
  /** Физическая ёмкость диска в байтах (`null`, если не передана контроллером). */
  capacityBytes: z.number().int().nonnegative().nullable(),
  /** Остаток ресурса в процентах `0..100` (`null` для HDD или без датчика износа). */
  lifePercent: z.number().int().min(0).max(100).nullable(),
  /** Итог самодиагностики S.M.A.R.T. (`true` = норма, `false` = сбой, `null` = неизвестно). */
  smartPassed: z.boolean().nullable(),
  /** Текущая температура накопителя в °C (`null`, если датчик недоступен). */
  temperatureC: z.number().int().min(-50).max(150).nullable(),
  /** Время наработки во включённом состоянии в часах. */
  powerOnHours: z.number().int().nonnegative().nullable(),
  /** Суммарный объём записанных данных за всё время в байтах. */
  dataWrittenBytes: z.number().int().nonnegative().nullable(),
  /** Запас резервных блоков NVMe в процентах `0..100`. */
  availableSparePercent: z.number().int().min(0).max(100).nullable(),
  /** Число зафиксированных ошибок носителя (`media_errors` / `Reallocated_Sector_Ct`). */
  mediaErrors: z.number().int().nonnegative().nullable(),
});
export type StorageDiskHealthItem = z.infer<typeof storageDiskHealthItemSchema>;

/** Снимок состояния всех физических накопителей сервера из read-only JSON хоста (#1609). */
export const storageDiskHealthSchema = z.object({
  /** Время последнего замера S.M.A.R.T. на хосте (UTC ISO 8601). */
  collectedAt: z.iso.datetime(),
  /** Список обнаруженных физических накопителей (до 32). */
  disks: z.array(storageDiskHealthItemSchema).max(32),
});
export type StorageDiskHealth = z.infer<typeof storageDiskHealthSchema>;

/** Элемент топ-5 файлов с наибольшей экономией места благодаря дедупликации (#1504). */
export const storageTopSavedFileSchema = z.object({
  /** ID представительного файла для открытия окна «Сведения о файле». */
  id: z.uuid(),
  name: z.string().min(1),
  mime: z.string().min(1),
  category: storageFileCategorySchema,
  /** Количество видимых активных привязок этого физического файла. */
  copyCount: z.number().int().min(2),
  /** Физический размер одного экземпляра на диске. */
  physicalBytes: z.number().int().nonnegative(),
  /** Сэкономленный объём на диске (`(copyCount - 1) * physicalBytes`). */
  savedBytes: z.number().int().nonnegative(),
});
export type StorageTopSavedFile = z.infer<typeof storageTopSavedFileSchema>;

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
  /** Количество уникальных физических активных файлов в SILO (1 строка = 1 файл на диске). */
  uniqueActiveCount: z.number().int().nonnegative(),
  /** Количество уникальных физических файлов в 30-дневной корзине. */
  uniqueTrashCount: z.number().int().nonnegative(),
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
  /** Общее число активных привязок (ссылок в чатах, задачах, письмах). */
  activeCount: z.number().int().nonnegative(),
  /** Общее число привязок в 30-дневной корзине. */
  trashCount: z.number().int().nonnegative(),
  oldVersionsCount: z.number().int().nonnegative(),
  /** Топ-5 файлов с наибольшей экономией места благодаря дедупликации. */
  topSavedFiles: z.array(storageTopSavedFileSchema),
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
  diskHealth: storageDiskHealthSchema.nullable(),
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

export * from './storage-admin-files.schemas.js';
