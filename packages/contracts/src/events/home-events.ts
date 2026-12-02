import { z } from 'zod';

/**
 * Каталог доменных событий модуля «Главная» (#1201, эпик #40; I9).
 * Событие рассылается широковещательно (без `audience`) в presence-комнату
 * gateway: когда редактор сохраняет или сбрасывает корпоративную Главную,
 * клиенты инвалидируют кэш раскладки без перезагрузки страницы.
 */
export const HOME_EVENTS = {
  DASHBOARD_UPDATED: 'home.dashboard_updated',
} as const;

export type HomeEventType = (typeof HOME_EVENTS)[keyof typeof HOME_EVENTS];

/** Широковещательные события Главной: gateway рассылает в комнату `presence`. */
export const HOME_BROADCAST_EVENTS: readonly string[] = [HOME_EVENTS.DASHBOARD_UPDATED];

/** Минимальный payload события изменения документа дашборда. */
export const homeDashboardUpdatedPayloadSchema = z.object({
  scope: z.enum(['home', 'project', 'report']),
  scopeId: z.string().min(1).max(64),
  revision: z.number().int().min(0),
});
export type HomeDashboardUpdatedPayload = z.infer<typeof homeDashboardUpdatedPayloadSchema>;
