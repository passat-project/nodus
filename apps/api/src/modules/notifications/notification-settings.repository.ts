import { Prisma } from '../../generated/prisma/client.js';
import {
  CONFIGURABLE_NOTIFICATION_CATEGORIES,
  DEFAULT_NOTIFICATION_CATEGORIES,
  mergeNotificationCategories,
  notificationSoundPresetSchema,
  type NotificationSettings,
  type NotificationSoundPreset,
  type UpdateNotificationSettingsBody,
} from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';
import type { TransactionClient } from '../../core/database/transaction-runner.js';

/** Клиент БД для чтения/записи настроек уведомлений: обычный `PrismaService` или активная транзакция. */
type SettingsDbClient = PrismaService | TransactionClient;

/** Дефолты настроек уведомлений до создания строки в БД (зеркало DEFAULT колонок, #1578, #2017, #2021). */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  dndEnabled: true,
  dndStart: '22:00',
  dndEnd: '08:00',
  pauseUntil: null,
  categories: DEFAULT_NOTIFICATION_CATEGORIES,
  soundEnabled: true,
  soundPreset: 'nodus',
};

interface NotificationSettingsRow {
  dnd_enabled: boolean;
  dnd_start: string;
  dnd_end: string;
  pause_until: Date | null;
  categories: Prisma.JsonValue;
  sound_enabled: boolean;
  sound_preset: string;
}

/** Безопасно приводит код мелодии из БД к валидному пресету (fallback на `'nodus'`). */
function normalizeSoundPreset(raw: string | null | undefined): NotificationSoundPreset {
  const parsed = notificationSoundPresetSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_NOTIFICATION_SETTINGS.soundPreset;
}

/** Преобразует строку БД `notification_settings` в контрактный DTO `NotificationSettings`. */
function mapSettingsRow(row: NotificationSettingsRow): NotificationSettings {
  return {
    dndEnabled: row.dnd_enabled,
    dndStart: row.dnd_start,
    dndEnd: row.dnd_end,
    pauseUntil: row.pause_until ? row.pause_until.toISOString() : null,
    categories: mergeNotificationCategories(row.categories),
    soundEnabled: row.sound_enabled ?? DEFAULT_NOTIFICATION_SETTINGS.soundEnabled,
    soundPreset: normalizeSoundPreset(row.sound_preset),
  };
}

/** Строит JSONB-выражение для атомарного слияния частичного патча категорий в PostgreSQL (#2021). */
function buildCategoriesUpdateSql(patch: UpdateNotificationSettingsBody['categories']): Prisma.Sql {
  if (!patch) return Prisma.sql`notification_settings.categories`;
  const parts: Prisma.Sql[] = [];
  for (const key of CONFIGURABLE_NOTIFICATION_CATEGORIES) {
    const item = patch[key];
    if (
      !item ||
      (item.bell === undefined && item.push === undefined && item.taskbar === undefined)
    ) {
      continue;
    }
    const partialObj: Record<string, boolean> = {};
    if (item.bell !== undefined) partialObj.bell = item.bell;
    if (item.push !== undefined) partialObj.push = item.push;
    if (item.taskbar !== undefined) partialObj.taskbar = item.taskbar;
    const partialJson = JSON.stringify(partialObj);
    parts.push(
      Prisma.sql`jsonb_build_object(${key}::text, COALESCE(notification_settings.categories->${key}::text, '{}'::jsonb) || ${partialJson}::jsonb)`,
    );
  }
  if (parts.length === 0) return Prisma.sql`notification_settings.categories`;
  return Prisma.sql`(notification_settings.categories || ${Prisma.join(parts, ' || ')})`;
}

/** Читает строку личных настроек уведомлений пользователя (null — применять дефолты). */
export async function queryNotificationSettings(
  prisma: SettingsDbClient,
  userId: string,
): Promise<NotificationSettings | null> {
  const rows = await prisma.$queryRaw<NotificationSettingsRow[]>(Prisma.sql`
    SELECT dnd_enabled, dnd_start, dnd_end, pause_until, categories, sound_enabled, sound_preset
    FROM notification_settings
    WHERE user_id = ${userId}::uuid
  `);
  return rows[0] ? mapSettingsRow(rows[0]) : null;
}

/** Пакетно читает настройки получателей одним SQL-запросом (групповой fan-out, #1278). */
export async function queryNotificationSettingsBatch(
  prisma: SettingsDbClient,
  userIds: readonly string[],
): Promise<Map<string, NotificationSettings>> {
  const unique = [...new Set(userIds)];
  const result = new Map<string, NotificationSettings>();
  if (unique.length === 0) return result;
  const rows = await prisma.$queryRaw<Array<NotificationSettingsRow & { user_id: string }>>(
    Prisma.sql`
      SELECT user_id, dnd_enabled, dnd_start, dnd_end, pause_until, categories, sound_enabled, sound_preset
      FROM notification_settings
      WHERE user_id = ANY(${unique}::uuid[])
    `,
  );
  for (const row of rows) {
    result.set(row.user_id, mapSettingsRow(row));
  }
  return result;
}

/** Атомарный частичный upsert настроек через `ON CONFLICT DO UPDATE` с `COALESCE` и глубоким merge `categories`. */
export async function upsertNotificationSettings(
  prisma: SettingsDbClient,
  userId: string,
  patch: Partial<UpdateNotificationSettingsBody>,
): Promise<NotificationSettings> {
  const enabled = patch.dndEnabled ?? null;
  const start = patch.dndStart ?? null;
  const end = patch.dndEnd ?? null;
  const hasPauseUntil = patch.pauseUntil !== undefined;
  const pauseUntilDate = patch.pauseUntil ? new Date(patch.pauseUntil) : null;
  const initialCategoriesJson = JSON.stringify(
    patch.categories ? mergeNotificationCategories(patch.categories) : {},
  );
  const categoriesUpdateSql = buildCategoriesUpdateSql(patch.categories);
  const soundEnabled = patch.soundEnabled ?? null;
  const soundPreset = patch.soundPreset ?? null;

  const rows = await prisma.$queryRaw<NotificationSettingsRow[]>(Prisma.sql`
    INSERT INTO notification_settings (
      user_id, dnd_enabled, dnd_start, dnd_end, pause_until, categories, sound_enabled, sound_preset
    )
    VALUES (
      ${userId}::uuid,
      COALESCE(${enabled}::boolean, ${DEFAULT_NOTIFICATION_SETTINGS.dndEnabled}),
      COALESCE(${start}::text, ${DEFAULT_NOTIFICATION_SETTINGS.dndStart}),
      COALESCE(${end}::text, ${DEFAULT_NOTIFICATION_SETTINGS.dndEnd}),
      ${pauseUntilDate}::timestamptz,
      ${initialCategoriesJson}::jsonb,
      COALESCE(${soundEnabled}::boolean, ${DEFAULT_NOTIFICATION_SETTINGS.soundEnabled}),
      COALESCE(${soundPreset}::text, ${DEFAULT_NOTIFICATION_SETTINGS.soundPreset})
    )
    ON CONFLICT (user_id) DO UPDATE SET
      dnd_enabled = COALESCE(${enabled}::boolean, notification_settings.dnd_enabled),
      dnd_start = COALESCE(${start}::text, notification_settings.dnd_start),
      dnd_end = COALESCE(${end}::text, notification_settings.dnd_end),
      pause_until = CASE
        WHEN ${hasPauseUntil}::boolean THEN ${pauseUntilDate}::timestamptz
        ELSE notification_settings.pause_until
      END,
      categories = ${categoriesUpdateSql},
      sound_enabled = COALESCE(${soundEnabled}::boolean, notification_settings.sound_enabled),
      sound_preset = COALESCE(${soundPreset}::text, notification_settings.sound_preset)
    RETURNING dnd_enabled, dnd_start, dnd_end, pause_until, categories, sound_enabled, sound_preset
  `);
  return mapSettingsRow(rows[0]!);
}
