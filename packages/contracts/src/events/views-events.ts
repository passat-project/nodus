import { z } from 'zod';

import { listEntitySchema } from '../lists/list-view.schemas.js';

/**
 * Доменные события модуля `views` (#1319, I9): рассылаются широковещательно в
 * presence-комнату при изменении общих фильтров компании или команды админа
 * «Применить для всех», чтобы клиенты обновили кэш без F5.
 */
export const VIEWS_EVENTS = {
  COMPANY_FILTERS_CHANGED: 'views.company_filters_changed',
} as const;

export type ViewsEventType = (typeof VIEWS_EVENTS)[keyof typeof VIEWS_EVENTS];

/** Широковещательные события модуля `views` для маршрутизации в `PRESENCE_ROOM` gateway. */
export const VIEWS_BROADCAST_EVENTS: readonly string[] = [VIEWS_EVENTS.COMPANY_FILTERS_CHANGED];

/** Payload события `views.company_filters_changed`. */
export const companyFiltersChangedPayloadSchema = z.object({
  viewKey: z.string().min(1).max(80),
  entity: listEntitySchema,
  kind: z.enum(['filter', 'defaults']),
});
export type CompanyFiltersChangedPayload = z.infer<typeof companyFiltersChangedPayloadSchema>;
