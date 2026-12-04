import type { InjectionToken } from '@nestjs/common';

import type { CardTabsActor } from '../../../core/lists/card-default-tabs.helper.js';

/**
 * Read-порт сохранённых списков для проверки прав закреплённых вкладок карточек
 * в чужих модулях (tasks, correspondence, projects — ADR-0012, #637).
 */
export const SAVED_VIEW_READER: InjectionToken = 'SAVED_VIEW_READER';

export interface SavedViewReader {
  /** Может ли пользователь видеть сохранённый список с указанным `viewId` (без оракула). */
  canView(viewId: string, actor: CardTabsActor): Promise<boolean>;
}
