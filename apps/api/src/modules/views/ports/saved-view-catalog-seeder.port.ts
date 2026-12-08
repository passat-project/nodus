import type { InjectionToken } from '@nestjs/common';
import type {
  ListEntity,
  ListFilter,
  ListGroup,
  ListSort,
  ListTotal,
  ListViewColumn,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт «засева один раз» системных сохранённых списков (`saved_views`, ADR-0021, #638):
 * создаёт `type_default`-список по детерминированному `id`, если его ещё нет.
 * Существующий список не перезаписывается — правки владельца сохраняются.
 */
export const SAVED_VIEW_CATALOG_SEEDER: InjectionToken = 'SAVED_VIEW_CATALOG_SEEDER';

/** Описание системного сохранённого списка типа по умолчанию. */
export interface CatalogSavedViewSeed {
  id: string;
  name: string;
  entity: ListEntity;
  typeId: string;
  filter: ListFilter;
  sort?: readonly ListSort[];
  group?: ListGroup | null;
  totals?: readonly ListTotal[];
  columns: readonly ListViewColumn[];
}

export interface SavedViewCatalogSeeder {
  /** Создаёт сохранённый список типа по умолчанию, если записи с таким `id` ещё нет. */
  ensureTypeDefaultView(tx: TransactionClient, seed: CatalogSavedViewSeed): Promise<boolean>;
}
