import { Injectable } from '@nestjs/common';

import type { CardTabsActor } from '../../../core/lists/card-default-tabs.helper.js';
import { SavedViewsService } from '../saved-views.service.js';
import type { SavedViewReader } from './saved-view-reader.port.js';

/** Реализация порта проверки видимости сохранённого списка для вкладок карточек (#637). */
@Injectable()
export class SavedViewReaderProvider implements SavedViewReader {
  constructor(private readonly views: SavedViewsService) {}

  canView(viewId: string, actor: CardTabsActor): Promise<boolean> {
    return this.views.canViewById(actor, viewId);
  }
}
