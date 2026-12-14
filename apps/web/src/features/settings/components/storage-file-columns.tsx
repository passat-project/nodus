import { Copy, Lock } from 'lucide-react';
import { ui, type StorageFileRow } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatDateTimeShort, formatStorageBytes } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import type { DataTableField } from '../../../shared/views/data-table.js';

const strings = ui.portalSettings.storage;

/**
 * Колонки канонической таблицы `DataTable` для реестра активных файлов (#1238):
 * файл (иконка типа, имя, замок для официальных писем, метка дубликата),
 * сотрудник, источник, тип, размер (оригинал + версии + превью), версии, дата.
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
              {row.sharedCopiesCount > 1 ? (
                <span
                  title={`${strings.badges.sharedFileHint} (${row.sharedCopiesCount})`}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-label-xs text-muted-foreground tabular-nums"
                >
                  <Copy className="size-3" strokeWidth={1.75} aria-hidden />
                  <span>×{row.sharedCopiesCount}</span>
                </span>
              ) : row.isDuplicateCandidate ? (
                <span
                  title={strings.badges.duplicateCandidate}
                  className="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-label-xs text-muted-foreground"
                >
                  <Copy className="size-3" strokeWidth={1.75} aria-hidden />
                </span>
              ) : null}
            </div>
            {row.contextLabel ? (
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
      label: strings.columns.owner,
      defaultVisible: true,
      defaultWidth: 165,
      minWidth: 130,
      sortValue: (row) => row.owner.displayName,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <PersonAvatar
            name={row.owner.displayName}
            avatarUrl={row.owner.avatarUrl}
            className="size-6 shrink-0"
            decorative
          />
          <div className="min-w-0">
            <div className="truncate text-body-xs text-foreground" title={row.owner.displayName}>
              {row.owner.displayName}
            </div>
            {row.owner.departmentName ? (
              <div className="truncate text-label-xs text-muted-foreground">
                {row.owner.departmentName}
              </div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'source',
      label: strings.columns.source,
      defaultVisible: true,
      defaultWidth: 125,
      minWidth: 100,
      sortValue: (row) => strings.sources[row.source],
      render: (row) => <NodeChip>{strings.sources[row.source]}</NodeChip>,
    },
    {
      id: 'category',
      label: strings.columns.category,
      defaultVisible: true,
      defaultWidth: 105,
      minWidth: 86,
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
