import type { FilterGroup } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';
import type { ListCfDef } from '../lists/list-ext-sql.js';
import type { ResolvedActorResult } from './filter-actor-resolver.port.js';

/** Актёр запроса для оценки `filterTree` строго поверх прав доступа (I8). */
export interface FilterTreeEvalActor {
  id: string;
  permissions: readonly string[];
}

/** Параметры оценки `filterTree` определения ссылочного атрибута (#1749). */
export interface FilterTreeEvalContext {
  actor: FilterTreeEvalActor;
  filterTree: FilterGroup | null;
  defs: ReadonlyMap<string, ListCfDef>;
  resolvedActors: ResolvedActorResult;
  now?: Date;
  registryId?: string;
  tx?: TransactionClient;
}

/**
 * Универсальный контракт оценки `settings.filterTree` ссылочного атрибута (#1749).
 * Каждый модуль-владелец реализует его на своём read-порте строго поверх
 * собственного `rbacWhere` и `*FilterSqlSpec` (I3 + I8 — права доступа выше фильтра).
 */
export interface FilterTreeEvalCapability {
  /** Сколько видимых актёру записей подходит под `filterTree` (превью в конструкторе). */
  countMatchingFilter?(ctx: FilterTreeEvalContext): Promise<number>;

  /** Какие из переданных `ids` (уже видимых актёру) подходят под `filterTree`. */
  filterMatchingIds?(
    ids: readonly string[],
    ctx: FilterTreeEvalContext & { filterTree: FilterGroup },
  ): Promise<ReadonlySet<string>>;
}

/** Проверяет, содержит ли дерево `filterTree` хотя бы одно правило по указанному полю. */
export function filterTreeHasField(tree: FilterGroup | null | undefined, field: string): boolean {
  if (!tree) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule' && item.field === field) return true;
    if (item.kind === 'group' && item.items.some((rule) => rule.field === field)) return true;
  }
  return false;
}

/** Проверяет, содержит ли дерево `filterTree` хотя бы одно правило по кастомному атрибуту `cf.*`. */
export function filterTreeHasCustomField(tree: FilterGroup | null | undefined): boolean {
  if (!tree) return false;
  for (const item of tree.items) {
    if (item.kind === 'rule' && item.field.startsWith('cf.')) return true;
    if (item.kind === 'group' && item.items.some((rule) => rule.field.startsWith('cf.'))) {
      return true;
    }
  }
  return false;
}
