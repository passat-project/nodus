import { Injectable } from '@nestjs/common';
import type { AuthUser, FilterGroup, ListEntity } from '@nodus/contracts';

import type { CardTabsActor } from '../../../core/lists/card-default-tabs.helper.js';
import { SavedViewsService } from '../saved-views.service.js';
import type { SavedViewReader, SavedViewScopeContext } from './saved-view-reader.port.js';

/** Реализация порта чтения сохранённых фильтров для вкладок карточек и `?viewId=` (#637, #1319). */
@Injectable()
export class SavedViewReaderProvider implements SavedViewReader {
  constructor(private readonly views: SavedViewsService) {}

  canView(viewId: string, actor: CardTabsActor): Promise<boolean> {
    return this.views.canViewById(actor, viewId);
  }

  resolveFilterTree(
    viewId: string,
    entity: ListEntity,
    actor: AuthUser,
    scopeCtx?: SavedViewScopeContext,
  ): Promise<FilterGroup> {
    return this.views.resolveFilterTree(viewId, entity, actor, scopeCtx);
  }
}
