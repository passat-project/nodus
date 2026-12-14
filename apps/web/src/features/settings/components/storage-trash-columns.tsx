import { ui, type StorageTrashRow } from '@nodus/contracts';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatDateTimeShort, formatStorageBytes } from '../../../shared/lib/format.js';
import type { DataTableField } from '../../../shared/views/data-table.js';
import { StorageOwnersCell, StorageSourcesCell } from './storage-avatar-stack.js';

const strings = ui.portalSettings.storage;

/** Колонки канонической таблицы 30-дневной корзины «Хранилища» (#1238, #1504). */
export function buildStorageTrashColumns(): DataTableField<StorageTrashRow>[] {
  return [
    {
      id: 'name',
      label: strings.columns.file,
      defaultVisible: true,
      locked: true,
      flex: true,
      defaultWidth: 230,
      minWidth: 165,
      maxWidth: 480,
      sortValue: (row) => row.name,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <FileTypeIcon mime={row.mime} className="size-5 shrink-0 opacity-75" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-body-xs font-medium text-foreground" title={row.name}>
                {row.name}
              </span>
              {row.activeCopiesCount > 0 ? (
                <span
                  title={strings.badges.trashHeldByActiveHint}
                  className="inline-flex shrink-0 items-center rounded bg-muted px-1.5 py-0.5 text-label-xs text-muted-foreground"
                >
                  {strings.badges.trashHeldByActive}
                </span>
              ) : null}
            </div>
            {row.copyCount === 1 && row.contextLabel ? (
              <div className="truncate text-label-xs text-muted-foreground">{row.contextLabel}</div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'owner',
      label: strings.columns.owners,
      defaultVisible: true,
      defaultWidth: 155,
      minWidth: 120,
      maxWidth: 240,
      sortValue: (row) => row.owner.displayName,
      render: (row) => <StorageOwnersCell owners={row.owners} />,
    },
    {
      id: 'source',
      label: strings.columns.whereUsed,
      defaultVisible: true,
      defaultWidth: 175,
      minWidth: 120,
      maxWidth: 260,
      sortValue: (row) => strings.sources[row.source],
      render: (row) => <StorageSourcesCell sources={row.sources} copyCount={row.copyCount} />,
    },
    {
      id: 'deletedReason',
      label: strings.columns.deletedReason,
      defaultVisible: true,
      defaultWidth: 165,
      minWidth: 130,
      maxWidth: 240,
      sortValue: (row) => strings.reasons[row.deletedReason],
      render: (row) => (
        <span className="truncate text-body-xs text-muted-foreground">
          {strings.reasons[row.deletedReason]}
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
      id: 'daysLeft',
      label: strings.columns.daysLeft,
      defaultVisible: true,
      defaultWidth: 88,
      minWidth: 76,
      maxWidth: 120,
      align: 'end',
      sortValue: (row) => row.daysLeft,
      render: (row) => (
        <span
          className={
            row.daysLeft <= 5
              ? 'font-mono text-label-sm font-medium text-danger tabular-nums'
              : 'font-mono text-label-sm text-muted-foreground tabular-nums'
          }
        >
          {row.daysLeft} {strings.badges.daysLeftSuffix}
        </span>
      ),
    },
    {
      id: 'deletedAt',
      label: strings.columns.deletedAt,
      defaultVisible: false,
      defaultWidth: 120,
      minWidth: 108,
      maxWidth: 160,
      align: 'end',
      sortValue: (row) => row.deletedAt,
      render: (row) => (
        <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
          {formatDateTimeShort(row.deletedAt)}
        </span>
      ),
    },
  ];
}
