import type { InjectionToken } from '@nestjs/common';
import type { AuthUser, FilterGroup, ListEntity } from '@nodus/contracts';

import type { CardTabsActor } from '../../../core/lists/card-default-tabs.helper.js';

/**
 * Read-порт сохранённых фильтров для проверки прав закреплённых вкладок карточек
 * и резолва `?viewId=<uuid>` в модулях списков (ADR-0012, #637, #1319).
 */
export const SAVED_VIEW_READER: InjectionToken = 'SAVED_VIEW_READER';

export interface SavedViewScopeContext {
  projectId?: string;
  registryId?: string;
}

export interface SavedViewReader {
  /** Может ли пользователь видеть сохранённый фильтр с указанным `viewId` (без оракула). */
  canView(viewId: string, actor: CardTabsActor): Promise<boolean>;

  /**
   * Загружает и возвращает эффективное дерево условий `FilterGroup` по `viewId` (#1319).
   * - Чужой `personal` или недоступная рамка → `404 NOT_FOUND` (без оракула).
   * - Несовпадение `entity` или применение проектного/реестрового вида вне его рамки → `422 LIST_FIELD_INVALID`.
   */
  resolveFilterTree(
    viewId: string,
    entity: ListEntity,
    actor: AuthUser,
    scopeCtx?: SavedViewScopeContext,
  ): Promise<FilterGroup>;
}
