import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  CSV_EXPORT,
  ErrorCode,
  LIST_VIEW_LIMITS,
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

import { DomainException } from '../../core/errors/domain-exception.js';
import type { FeatureFlagService } from '../../core/feature-flags/feature-flag.service.js';
import { formatCsvLine } from '../../core/lists/list-csv.js';
import type {
  FilterActorResolver,
  ResolvedActorResult,
} from '../../core/ports/filter-actor-resolver.port.js';
import type { CustomFieldRegistry } from '../custom-fields/ports/custom-field-registry.port.js';
import { dedupeExportColumns } from './list-export-columns.js';
import type { ListExportQuery, ListExportSource } from './list-export-source.port.js';

/** Проверяет совместимость сущности экспорта и выбранной рамки `scope`. */
export function assertExportScope(body: CreateListExportBody): void {
  if (!isExportableListEntity(body.entity)) {
    throw new DomainException(
      ErrorCode.LIST_FIELD_INVALID,
      'Export of this entity is not available',
      { entity: body.entity },
      422,
    );
  }
  if (body.entity === 'folder' && body.scope.kind !== 'project') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Folder export requires project scope',
      { entity: body.entity, scope: body.scope.kind },
      422,
    );
  }
  if (body.entity === 'registry_row' && body.scope.kind !== 'registry') {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Registry export requires registry scope',
      { entity: body.entity, scope: body.scope.kind },
      422,
    );
  }
}

/** Собирает `ListExportQuery` из сохранённой записи фонового экспорта. */
export function buildQueuedExportQuery(
  entity: CreateListExportBody['entity'],
  row: {
    scopeJson: unknown;
    filterJson: unknown;
    filterTreeJson: unknown;
    sortJson: unknown;
  },
  resolvedActors: ResolvedActorResult | undefined,
): ListExportQuery {
  const rawScope = (row.scopeJson ?? {}) as Record<string, unknown>;
  const { __letterJournal, __search, ...cleanScope } = rawScope;
  const savedTrees = Array.isArray(row.filterTreeJson)
    ? (row.filterTreeJson as unknown as FilterGroup[])
    : [];
  const search = typeof __search === 'string' && __search.trim().length > 0 ? __search.trim() : '';
  return {
    entity,
    scope: cleanScope as CreateListExportBody['scope'],
    filter: row.filterJson as CreateListExportBody['filter'],
    ...(savedTrees.length > 0 ? { filterTrees: savedTrees } : {}),
    ...(resolvedActors ? { resolvedActors } : {}),
    ...(search ? { search } : {}),
    sort: row.sortJson as CreateListExportBody['sort'],
    ...(__letterJournal
      ? { letterJournal: __letterJournal as CreateListExportBody['letterJournal'] }
      : {}),
  };
}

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

/** Потолок размера файла CSV (200 МБ — синхронно с `STORAGE_MAX_FILE_BYTES`, без импорта модуля files). */
export const EXPORT_CSV_MAX_BYTES = 200 * 1024 * 1024;

/** Собирает заголовок колонок CSV для сущности с учётом имён кастомных полей и показателей. */
async function buildExportHeader(
  actor: AuthUser,
  query: ListExportQuery,
  columns: ReturnType<typeof dedupeExportColumns>,
  source: ListExportSource,
  customFields: CustomFieldRegistry,
): Promise<string[]> {
  const [defs, extraLabels] = await Promise.all([
    customFields.definitions(),
    source.columnLabels ? source.columnLabels(actor, query) : Promise.resolve(undefined),
  ]);
  const defNames = new Map(defs.map((d) => [d.id, d.name]));
  return columns.map((column) => {
    const cfId = customFieldIdOfKey(column.field);
    if (cfId !== null) return defNames.get(cfId) ?? listsStrings.removedFieldLabel;
    const extra = extraLabels?.get(column.field);
    if (extra) return extra;
    if (indicatorIdOfKey(column.field) !== null || ancestorKindIdOfKey(column.field) !== null) {
      return listsStrings.removedFieldLabel;
    }
    return listSystemFieldLabel(query.entity, column.field as ListSystemField) ?? column.field;
  });
}

/**
 * Потоковая запись CSV во временный файл на диске без буферизации 100k строк в RAM:
 * контролирует `csvMaxRows` и `maxBytes` (`STORAGE_MAX_FILE_BYTES`), при ошибке
 * закрывает и удаляет временный файл.
 */
export async function writeExportCsvTempFile(
  actor: AuthUser,
  query: ListExportQuery,
  rawColumns: CreateListExportBody['columns'],
  source: ListExportSource,
  customFields: CustomFieldRegistry,
  opts: { maxRows?: number; maxBytes?: number } = {},
): Promise<{ filePath: string; size: number; rowCount: number }> {
  const maxRows = opts.maxRows ?? LIST_VIEW_LIMITS.csvMaxRows;
  const maxBytes = opts.maxBytes ?? EXPORT_CSV_MAX_BYTES;
  const columns = dedupeExportColumns(rawColumns);
  const header = await buildExportHeader(actor, query, columns, source, customFields);

  const filePath = join(tmpdir(), `nodus-export-${randomUUID()}.csv`);
  const stream = createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
  let streamError: Error | null = null;
  // Постоянный обработчик предотвращает неперехваченное событие 'error' на WriteStream при сбое ФС.
  stream.on('error', (err) => {
    streamError = err;
  });
  let size = 0;
  let rowCount = 0;

  const assertStreamHealthy = (): void => {
    if (streamError) throw streamError;
    if (stream.destroyed) throw new Error('Export write stream was closed unexpectedly');
  };

  const writeChunk = async (text: string): Promise<void> => {
    assertStreamHealthy();
    const buf = Buffer.from(text, 'utf8');
    size += buf.byteLength;
    if (size > maxBytes) {
      throw new DomainException(
        ErrorCode.VALIDATION_FAILED,
        'Export file exceeds maximum allowed size',
        { maxBytes },
        413,
      );
    }
    if (!stream.write(buf)) {
      assertStreamHealthy();
      await once(stream, 'drain');
      assertStreamHealthy();
    }
  };

  try {
    await writeChunk(`${CSV_EXPORT.bom}${formatCsvLine(header)}`);
    let batch = '';
    let batchCount = 0;
    for await (const row of source.rows(actor, query)) {
      assertStreamHealthy();
      rowCount += 1;
      if (rowCount > maxRows) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          'Export selection is too large, narrow the filter',
          { rows: rowCount, max: maxRows },
          422,
        );
      }
      batch += formatCsvLine(columns.map((column) => row.values[column.field] ?? null));
      batchCount += 1;
      if (batchCount >= 500) {
        await writeChunk(batch);
        batch = '';
        batchCount = 0;
      }
    }
    if (batch.length > 0) await writeChunk(batch);
    assertStreamHealthy();
    stream.end();
    await once(stream, 'finish');
    if (!stream.closed) {
      await once(stream, 'close');
    }
    if (streamError) throw streamError;
    return { filePath, size, rowCount };
  } catch (error) {
    stream.destroy();
    if (!stream.closed) {
      await once(stream, 'close').catch(() => undefined);
    }
    await unlink(filePath).catch(() => undefined);
    throw error;
  }
}

/**
 * Компактная буферная сборка CSV (для малых выборок и unit-тестов).
 */
export async function buildExportCsvBuffer(
  actor: AuthUser,
  query: ListExportQuery,
  rawColumns: CreateListExportBody['columns'],
  source: ListExportSource,
  customFields: CustomFieldRegistry,
): Promise<{ buffer: Buffer; rowCount: number }> {
  const columns = dedupeExportColumns(rawColumns);
  const header = await buildExportHeader(actor, query, columns, source, customFields);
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
