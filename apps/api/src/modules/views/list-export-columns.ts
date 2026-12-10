import {
  ErrorCode,
  LIST_SYSTEM_FIELDS_BY_ENTITY,
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  indicatorIdOfKey,
  type CreateListExportBody,
} from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';

/** Удаляет дубликаты колонок по ключу `field`, защищая от OOM-множителя (SEC-15). */
export function dedupeExportColumns(
  columns: CreateListExportBody['columns'],
): CreateListExportBody['columns'] {
  const seen = new Set<string>();
  return columns.filter((col) => {
    if (seen.has(col.field)) return false;
    seen.add(col.field);
    return true;
  });
}

/** Проверяет применимость и уникальность колонок экспорта сущности (SEC-15, #435). */
export function assertExportColumns(body: CreateListExportBody): void {
  const system = LIST_SYSTEM_FIELDS_BY_ENTITY[body.entity] as readonly string[];
  const seen = new Set<string>();
  for (const column of body.columns) {
    if (seen.has(column.field)) {
      throw new DomainException(ErrorCode.LIST_EXPORT_COLUMN_INVALID, 'Duplicate export column', {
        field: column.field,
      });
    }
    seen.add(column.field);
    const isFolderExtra =
      body.entity === 'folder' &&
      (indicatorIdOfKey(column.field) !== null || ancestorKindIdOfKey(column.field) !== null);
    if (
      customFieldIdOfKey(column.field) === null &&
      !isFolderExtra &&
      !system.includes(column.field)
    ) {
      throw new DomainException(
        ErrorCode.LIST_EXPORT_COLUMN_INVALID,
        'Export column is not applicable to this entity',
        { field: column.field },
      );
    }
  }
}
