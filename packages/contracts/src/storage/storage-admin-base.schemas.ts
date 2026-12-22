import { z } from 'zod';

import { userStatusSchema } from '../directory/user.schemas.js';

/**
 * Базовые перечисления и общие примитивы раздела «Настройки портала → Хранилище» (#1238):
 * вынесены в отдельный модуль, чтобы избежать циклических ESM-импортов между
 * схемами аналитики (`storage-admin.schemas.ts`) и реестра файлов (`storage-admin-files.schemas.ts`).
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
  'chat_conversation_deleted',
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

/** Тип физического накопителя сервера для короткой маркировки в интерфейсе (#1609). */
export const storageDiskKindSchema = z.enum(['nvme', 'ssd', 'sas', 'hdd']);
export type StorageDiskKind = z.infer<typeof storageDiskKindSchema>;

/** Краткая карточка владельца файла в таблицах «Хранилища». */
export const storageOwnerRefSchema = z.object({
  id: z.uuid(),
  displayName: z.string().min(1),
  departmentName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** HR-статус сотрудника для пометки «Уволен» в сведениях о файле (#1686). */
  status: userStatusSchema.optional(),
});
export type StorageOwnerRef = z.infer<typeof storageOwnerRefSchema>;
