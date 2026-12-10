import type { InjectionToken } from '@nestjs/common';
import type {
  PinnedCardTab,
  ProjectFolderTree,
  ProjectSchemeDocument,
  ProjectTypeForm,
  ProjectTypeRoles,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт «засева один раз» конфигурации типа проекта из системного каталога (ADR-0021, #638).
 * Универсальный контракт без доменной семантики: применяет форму, допустимые виды папок,
 * дерево папок, роли, схему работ и закреплённые вкладки к типу проекта по `code` ТОЛЬКО если
 * его не правили руками (`customizedAt === null`) и его `catalogRevision` меньше целевой.
 */
export const PROJECT_TYPE_CATALOG_SEEDER: InjectionToken = 'PROJECT_TYPE_CATALOG_SEEDER';

/** Описание патча конфигурации системного типа проекта. */
export interface CatalogProjectTypeSeed {
  code: string;
  revision: number;
  /** Атрибуты, которые нужно идемпотентно привязать к типу проекта перед сохранением формы/ролей. */
  fieldIds?: readonly string[];
  form?: ProjectTypeForm;
  kindIds?: readonly string[] | null;
  folderTree?: ProjectFolderTree | null;
  roles?: ProjectTypeRoles;
  scheme?: ProjectSchemeDocument;
  defaultTabs?: readonly PinnedCardTab[];
}

export interface ProjectTypeCatalogSeeder {
  /** Идентификаторы всех живых типов проектов (для расчёта `excludedProjectTypeIds`, #665). */
  liveProjectTypeIds(tx: TransactionClient): Promise<string[]>;
  /** Применяет системную ревизию конфигурации к типу проекта по `code` (идемпотентно). */
  seedCatalogProjectType(tx: TransactionClient, seed: CatalogProjectTypeSeed): Promise<boolean>;
}
