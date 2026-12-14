import { Lock } from 'lucide-react';
import { ui, type StorageFileRow } from '@nodus/contracts';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatDateTimeShort, formatStorageBytes } from '../../../shared/lib/format.js';
import type { DataTableField } from '../../../shared/views/data-table.js';
import { StorageOwnersCell, StorageSourcesCell } from './storage-avatar-stack.js';

const strings = ui.portalSettings.storage;

/**
 * Колонки канонической таблицы `DataTable` для реестра активных физических файлов (#1238, #1504):
 * одна строка = один файл на диске SILO;
 * колонки: файл (с замком для официальных писем), сотрудники (аватар+имя или равноправная склейка
 * аватарок), где используется (чипы источников + число мест), тип, реальный размер, дата первой загрузки.
 */
export function storageFileColumns(): DataTableField<StorageFileRow>[] {
  return [
    {
      id: 'name',
      label: strings.columns.file,
      defaultVisible: true,
      locked: true,
      flex: true,
      defaultWidth: 240,
      minWidth: 170,
      maxWidth: 480,
      sortValue: (row) => row.name,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <FileTypeIcon mime={row.mime} className="size-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-body-xs font-medium text-foreground" title={row.name}>
                {row.name}
              </span>
              {row.locked ? (
                <span
                  title={strings.badges.officialLockedHint}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-warning-soft px-1.5 py-0.5 text-label-xs text-warning-foreground"
                >
                  <Lock className="size-3" strokeWidth={1.75} aria-hidden />
                  <span>{strings.badges.officialLocked}</span>
                </span>
              ) : null}
            </div>
            {row.copyCount === 1 && row.contextLabel ? (
              <div
                className="truncate text-label-xs text-muted-foreground"
                title={row.contextLabel}
              >
                {row.contextLabel}
              </div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'owner',
      label: strings.columns.owners,
      defaultVisible: true,
      defaultWidth: 165,
      minWidth: 130,
      maxWidth: 240,
      sortValue: (row) => row.owner.displayName,
      render: (row) => <StorageOwnersCell owners={row.owners} showDepartment />,
    },
    {
      id: 'source',
      label: strings.columns.whereUsed,
      defaultVisible: true,
      defaultWidth: 190,
      minWidth: 130,
      maxWidth: 260,
      sortValue: (row) => strings.sources[row.source],
      render: (row) => <StorageSourcesCell sources={row.sources} copyCount={row.copyCount} />,
    },
    {
      id: 'category',
      label: strings.columns.category,
      defaultVisible: true,
      defaultWidth: 110,
      minWidth: 88,
      maxWidth: 160,
      sortValue: (row) => strings.categories[row.category],
      render: (row) => (
        <span className="truncate text-body-xs text-muted-foreground">
          {strings.categories[row.category]}
        </span>
      ),
    },
    {
      id: 'totalBytes',
      label: strings.columns.size,
      defaultVisible: true,
      defaultWidth: 96,
      minWidth: 82,
      maxWidth: 130,
      align: 'end',
      sortValue: (row) => row.totalBytes,
      render: (row) => (
        <span className="font-mono text-body-xs font-medium text-foreground tabular-nums">
          {formatStorageBytes(row.totalBytes)}
        </span>
      ),
    },
    {
      id: 'versionCount',
      label: strings.columns.versions,
      defaultVisible: false,
      defaultWidth: 80,
      minWidth: 68,
      maxWidth: 110,
      align: 'end',
      sortValue: (row) => row.versionCount,
      render: (row) => (
        <span className="font-mono text-body-xs text-muted-foreground tabular-nums">
          {row.versionCount}
        </span>
      ),
    },
    {
      id: 'createdAt',
      label: strings.columns.createdAt,
      defaultVisible: true,
      defaultWidth: 120,
      minWidth: 108,
      maxWidth: 160,
      align: 'end',
      sortValue: (row) => row.createdAt,
      render: (row) => (
        <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
          {formatDateTimeShort(row.createdAt)}
        </span>
      ),
    },
  ];
}
