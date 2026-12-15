import {
  CSV_EXPORT,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  extractActorTokens,
  indicatorIdOfKey,
  isExportableListEntity,
  listSystemFieldLabel,
  listsStrings,
  type AuthUser,
  type CreateListExportBody,
  type ExportableListEntity,
  type FilterGroup,
  type ListEntity,
  type ListSystemField,
} from '@nodus/contracts';

import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { formatCsvLine } from '../../core/lists/list-csv.js';
import type {
  FilterActorResolver,
  ResolvedActorResult,
} from '../../core/ports/filter-actor-resolver.port.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import { dedupeExportColumns } from './list-export-columns.js';
import type { ListExportQuery, ListExportSource } from './list-export-source.port.js';

/** Имя файла выгрузки: «Выгрузка (Задачи) 2026-11-27.csv». */
export function exportFileName(entity: string): string {
  const label = listsStrings.listEntityLabels[entity as keyof typeof listsStrings.listEntityLabels];
  return `Выгрузка (${label ?? entity}) ${new Date().toISOString().slice(0, 10)}.csv`;
}

/** Проверка фичефлага модуля-владельца сущности строковым литералом (SEC-14, I10). */
export function isExportEntityEnabled(
  featureFlags: FeatureFlagService | undefined,
  entity: ListEntity,
): Promise<boolean> {
  if (!featureFlags) return Promise.resolve(true);
  if (!isExportableListEntity(entity)) return Promise.resolve(false);
  const exportable: ExportableListEntity = entity;
  if (exportable === 'task') return featureFlags.isEnabled('tasks');
  if (exportable === 'letter') return featureFlags.isEnabled('correspondence');
  if (exportable === 'folder') return featureFlags.isEnabled('projects');
  const _exhaustive: 'registry_row' = exportable;
  void _exhaustive;
  return featureFlags.isEnabled('registries');
}

/** Разворачивает `ActorToken` (me/user/dept) из деревьев фильтров выгрузки. */
export async function resolveExportActorTokens(
  actor: AuthUser,
  trees: readonly FilterGroup[],
  actorResolver: FilterActorResolver | undefined,
): Promise<ResolvedActorResult | undefined> {
  const tokens = extractActorTokens(trees);
  if (tokens.length === 0 || !actorResolver) return undefined;
  return actorResolver.resolveTokens(actor, tokens);
}

/**
 * Потоковая чанковая сборка CSV (SEC-15): вместо удержания массива 100k
 * объектов строк и двойного `lines.join` буферизует компактные UTF-8 чанки.
 */
export async function buildExportCsvBuffer(
  actor: AuthUser,
  query: ListExportQuery,
  rawColumns: CreateListExportBody['columns'],
  source: ListExportSource,
  customFields: CustomFieldRegistry,
): Promise<{ buffer: Buffer; rowCount: number }> {
  const columns = dedupeExportColumns(rawColumns);
  const [defs, extraLabels] = await Promise.all([
    customFields.definitions(),
    source.columnLabels ? source.columnLabels(actor, query) : Promise.resolve(undefined),
  ]);
  const defNames = new Map(defs.map((d) => [d.id, d.name]));
  const header = columns.map((column) => {
    const cfId = customFieldIdOfKey(column.field);
    if (cfId !== null) return defNames.get(cfId) ?? listsStrings.removedFieldLabel;
    const extra = extraLabels?.get(column.field);
    if (extra) return extra;
    if (indicatorIdOfKey(column.field) !== null || ancestorKindIdOfKey(column.field) !== null) {
      return listsStrings.removedFieldLabel;
    }
    return listSystemFieldLabel(query.entity, column.field as ListSystemField) ?? column.field;
  });
  const chunks: Buffer[] = [Buffer.from(`${CSV_EXPORT.bom}${formatCsvLine(header)}`, 'utf8')];
  let batch = '';
  let batchCount = 0;
  let rowCount = 0;
  for await (const row of source.rows(actor, query)) {
    batch += formatCsvLine(columns.map((column) => row.values[column.field] ?? null));
    batchCount += 1;
    rowCount += 1;
    if (batchCount >= 500) {
      chunks.push(Buffer.from(batch, 'utf8'));
      batch = '';
      batchCount = 0;
    }
  }
  if (batch.length > 0) chunks.push(Buffer.from(batch, 'utf8'));
  return { buffer: Buffer.concat(chunks), rowCount };
}
