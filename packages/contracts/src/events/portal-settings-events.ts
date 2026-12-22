import { z } from 'zod';

/**
 * Доменные события глобальных настроек портала (`portal-settings`, I9):
 * синхронизируют allowlist файловых серверов и другие системные параметры
 * между клиентами в реальном времени без F5.
 */
export const PORTAL_SETTINGS_EVENTS = {
  /** Обновлён список разрешённых файловых серверов (UNC-пути десктоп-клиента). */
  FILE_SERVERS_UPDATED: 'settings.file_servers_updated',
} as const;

/** Тип доменного события глобальных настроек портала. */
export type PortalSettingsEventType =
  (typeof PORTAL_SETTINGS_EVENTS)[keyof typeof PORTAL_SETTINGS_EVENTS];

/** Обезличенная полезная нагрузка события обновления списка файловых серверов. */
export const fileServersUpdatedPayloadSchema = z.object({
  /** Количество актуальных разрешённых серверов после сохранения. */
  count: z.number().int().min(0),
});
export type FileServersUpdatedPayload = z.infer<typeof fileServersUpdatedPayloadSchema>;
