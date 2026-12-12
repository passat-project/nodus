import { ui, type StorageTrashRow } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatDateTimeShort, formatStorageBytes } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DataTableField } from '../../../shared/views/data-table.js';

const strings = ui.portalSettings.storage;

/** Колонки канонической таблицы 30-дневной корзины «Хранилища» (#1238). */
export function buildStorageTrashColumns(): DataTableField<StorageTrashRow>[] {
  return [
    {
      id: 'name',
      label: strings.columns.file,
      defaultVisible: true,
      locked: true,
      flex: true,
      defaultWidth: 220,
      minWidth: 160,
      sortValue: (row) => row.name,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <FileTypeIcon mime={row.mime} className="size-5 shrink-0 opacity-75" />
          <div className="min-w-0">
            <div className="truncate text-body-xs font-medium text-foreground" title={row.name}>
              {row.name}
            </div>
            {row.contextLabel ? (
              <div className="truncate text-label-xs text-muted-foreground">{row.contextLabel}</div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'owner',
      label: strings.columns.owner,
      defaultVisible: true,
      defaultWidth: 155,
      minWidth: 120,
      sortValue: (row) => row.owner.displayName,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <PersonAvatar
            name={row.owner.displayName}
            avatarUrl={row.owner.avatarUrl}
            className="size-6 shrink-0"
            decorative
          />
          <span className="truncate text-body-xs text-foreground">{row.owner.displayName}</span>
        </div>
      ),
    },
    {
      id: 'source',
      label: strings.columns.source,
      defaultVisible: true,
      defaultWidth: 120,
      minWidth: 100,
      sortValue: (row) => strings.sources[row.source],
      render: (row) => <NodeChip>{strings.sources[row.source]}</NodeChip>,
    },
    {
      id: 'deletedReason',
      label: strings.columns.deletedReason,
      defaultVisible: true,
      defaultWidth: 165,
      minWidth: 130,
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
