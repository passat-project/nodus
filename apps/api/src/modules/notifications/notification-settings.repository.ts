import { Prisma } from '../../generated/prisma/client.js';
import {
  notificationSoundPresetSchema,
  type NotificationSettings,
  type NotificationSoundPreset,
  type UpdateNotificationSettingsBody,
} from '@nodus/contracts';

import type { PrismaService } from '../../core/database/prisma.service.js';

/** Дефолты настроек уведомлений до создания строки в БД (зеркало DEFAULT колонок, #1578, #2017). */
export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  dndEnabled: true,
  dndStart: '22:00',
  dndEnd: '08:00',
  soundEnabled: true,
  soundPreset: 'nodus',
};

interface NotificationSettingsRow {
  dnd_enabled: boolean;
  dnd_start: string;
  dnd_end: string;
  sound_enabled: boolean;
  sound_preset: string;
}

/** Безопасно приводит код мелодии из БД к валидному пресету (fallback на `'nodus'`). */
function normalizeSoundPreset(raw: string | null | undefined): NotificationSoundPreset {
  const parsed = notificationSoundPresetSchema.safeParse(raw);
  return parsed.success ? parsed.data : DEFAULT_NOTIFICATION_SETTINGS.soundPreset;
}

function mapSettingsRow(row: NotificationSettingsRow): NotificationSettings {
  return {
    dndEnabled: row.dnd_enabled,
    dndStart: row.dnd_start,
    dndEnd: row.dnd_end,
    soundEnabled: row.sound_enabled ?? DEFAULT_NOTIFICATION_SETTINGS.soundEnabled,
    soundPreset: normalizeSoundPreset(row.sound_preset),
  };
}

/** Читает строку личных настроек уведомлений пользователя (null — применять дефолты). */
export async function queryNotificationSettings(
  prisma: PrismaService,
  userId: string,
): Promise<NotificationSettings | null> {
  const rows = await prisma.$queryRaw<NotificationSettingsRow[]>(Prisma.sql`
    SELECT dnd_enabled, dnd_start, dnd_end, sound_enabled, sound_preset
    FROM notification_settings
    WHERE user_id = ${userId}::uuid
  `);
  return rows[0] ? mapSettingsRow(rows[0]) : null;
}

/** Пакетно читает настройки получателей одним SQL-запросом (групповой fan-out, #1278). */
export async function queryNotificationSettingsBatch(
  prisma: PrismaService,
  userIds: readonly string[],
): Promise<Map<string, NotificationSettings>> {
  const unique = [...new Set(userIds)];
  const result = new Map<string, NotificationSettings>();
  if (unique.length === 0) return result;
  const rows = await prisma.$queryRaw<Array<NotificationSettingsRow & { user_id: string }>>(
    Prisma.sql`
      SELECT user_id, dnd_enabled, dnd_start, dnd_end, sound_enabled, sound_preset
      FROM notification_settings
      WHERE user_id = ANY(${unique}::uuid[])
    `,
  );
  for (const row of rows) {
    result.set(row.user_id, mapSettingsRow(row));
  }
  return result;
}

/** Атомарный частичный upsert настроек через `ON CONFLICT DO UPDATE` с `COALESCE`. */
export async function upsertNotificationSettings(
  prisma: PrismaService,
  userId: string,
  patch: Partial<UpdateNotificationSettingsBody>,
): Promise<NotificationSettings> {
  const enabled = patch.dndEnabled ?? null;
  const start = patch.dndStart ?? null;
  const end = patch.dndEnd ?? null;
  const soundEnabled = patch.soundEnabled ?? null;
  const soundPreset = patch.soundPreset ?? null;
  const rows = await prisma.$queryRaw<NotificationSettingsRow[]>(Prisma.sql`
    INSERT INTO notification_settings (
      user_id, dnd_enabled, dnd_start, dnd_end, sound_enabled, sound_preset
    )
    VALUES (
      ${userId}::uuid,
      COALESCE(${enabled}::boolean, ${DEFAULT_NOTIFICATION_SETTINGS.dndEnabled}),
      COALESCE(${start}::text, ${DEFAULT_NOTIFICATION_SETTINGS.dndStart}),
      COALESCE(${end}::text, ${DEFAULT_NOTIFICATION_SETTINGS.dndEnd}),
      COALESCE(${soundEnabled}::boolean, ${DEFAULT_NOTIFICATION_SETTINGS.soundEnabled}),
      COALESCE(${soundPreset}::text, ${DEFAULT_NOTIFICATION_SETTINGS.soundPreset})
    )
    ON CONFLICT (user_id) DO UPDATE SET
      dnd_enabled = COALESCE(${enabled}::boolean, notification_settings.dnd_enabled),
      dnd_start = COALESCE(${start}::text, notification_settings.dnd_start),
      dnd_end = COALESCE(${end}::text, notification_settings.dnd_end),
      sound_enabled = COALESCE(${soundEnabled}::boolean, notification_settings.sound_enabled),
      sound_preset = COALESCE(${soundPreset}::text, notification_settings.sound_preset)
    RETURNING dnd_enabled, dnd_start, dnd_end, sound_enabled, sound_preset
  `);
  return mapSettingsRow(rows[0]!);
}
