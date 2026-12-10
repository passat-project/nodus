import type { InjectionToken } from '@nestjs/common';
import type { FolderActionDef, FolderIndicatorDef, NodeKindForm } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт «засева один раз» конфигурации вида папки из системного каталога (ADR-0021, #557).
 * Универсальный контракт без доменной семантики: применяет `form`, `titleFormula`, `indicators` и
 * `actions` к виду папки по `code` ТОЛЬКО если его не правили руками (`customizedAt === null`)
 * и его `catalogRevision` меньше целевой.
 */
export const NODE_KIND_CATALOG_SEEDER: InjectionToken = 'NODE_KIND_CATALOG_SEEDER';

/** Описание патча конфигурации системного вида папки. */
export interface CatalogNodeKindSeed {
  code: string;
  revision: number;
  form?: NodeKindForm;
  titleFormula?: string | null;
  indicators?: readonly FolderIndicatorDef[];
  actions?: readonly FolderActionDef[];
}

export interface NodeKindCatalogSeeder {
  /** Применяет системную ревизию конфигурации к виду папки по `code` (идемпотентно). */
  seedCatalogKind(tx: TransactionClient, seed: CatalogNodeKindSeed): Promise<boolean>;
}
