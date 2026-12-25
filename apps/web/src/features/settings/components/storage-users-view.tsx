import { useMemo } from 'react';
import { Bell, Files, MessageSquare } from 'lucide-react';
import { ui, type StorageUserRow, type UserStatus } from '@nodus/contracts';

import { useUsersList } from '../../../shared/api/users-list.js';
import { formatDateTimeShort, formatStorageBytes } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import {
  isDeactivatedUser,
  UserDeactivatedBadge,
} from '../../../shared/ui/user-deactivated-badge.js';
import { DataTable, type DataTableField } from '../../../shared/views/data-table.js';

const strings = ui.portalSettings.storage;
export const STORAGE_USERS_VIEW_KEY = 'settings.storage.users';

/** Колонки таблицы «По сотрудникам» (#1238). */
export function buildStorageUserColumns(
  onOpenUserFiles: (user: StorageUserRow, directOnly: boolean) => void,
  statusByUserId?: ReadonlyMap<string, UserStatus>,
): DataTableField<StorageUserRow>[] {
  return [
    {
      id: 'displayName',
      label: strings.columns.owner,
      defaultVisible: true,
      locked: true,
      flex: true,
      defaultWidth: 185,
      minWidth: 150,
      sortValue: (row) => row.displayName,
      render: (row) => (
        <div className="flex min-w-0 items-center gap-2">
          <PersonAvatar
            name={row.displayName}
            avatarUrl={row.avatarUrl}
            className="size-6 shrink-0"
            decorative
          />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <span
                className="truncate text-body-xs font-medium text-foreground"
                title={row.displayName}
              >
                {row.displayName}
              </span>
              <UserDeactivatedBadge status={statusByUserId?.get(row.userId)} />
            </div>
            {row.departmentName ? (
              <div className="truncate text-label-xs text-muted-foreground">
                {row.departmentName}
              </div>
            ) : null}
          </div>
        </div>
      ),
    },
    {
      id: 'totalBytes',
      label: strings.columns.totalVolume,
      defaultVisible: true,
      defaultWidth: 130,
      minWidth: 112,
      align: 'end',
      sortValue: (row) => row.totalBytes,
      render: (row) => (
        <div className="flex w-full items-center justify-end gap-2">
          <div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary"
              style={{ width: `${Math.min(100, row.sharePercent)}%` }}
            />
          </div>
          <span className="font-mono text-body-xs font-medium text-foreground tabular-nums">
            {formatStorageBytes(row.totalBytes)}
          </span>
        </div>
      ),
    },
    {
      id: 'directBytes',
      label: strings.columns.directVolume,
      defaultVisible: true,
      defaultWidth: 102,
      minWidth: 88,
      align: 'end',
      sortValue: (row) => row.directBytes,
      render: (row) =>
        row.directBytes > 0 ? (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenUserFiles(row, true);
            }}
            className="font-mono text-body-xs font-medium text-primary underline-offset-2 hover:underline tabular-nums"
          >
            {formatStorageBytes(row.directBytes)}
          </button>
        ) : (
          <span className="font-mono text-body-xs text-muted-foreground tabular-nums">—</span>
        ),
    },
    {
      id: 'workChatsBytes',
      label: strings.columns.workChatsVolume,
      defaultVisible: true,
      defaultWidth: 102,
      minWidth: 88,
      align: 'end',
      sortValue: (row) => row.workChatsBytes,
      render: (row) => (
        <span className="font-mono text-body-xs text-muted-foreground tabular-nums">
          {row.workChatsBytes > 0 ? formatStorageBytes(row.workChatsBytes) : '—'}
        </span>
      ),
    },
    {
      id: 'docsBytes',
      label: strings.columns.docsVolume,
      defaultVisible: true,
      defaultWidth: 96,
      minWidth: 84,
      align: 'end',
      sortValue: (row) => row.docsBytes,
      render: (row) => (
        <span className="font-mono text-body-xs text-muted-foreground tabular-nums">
          {row.docsBytes > 0 ? formatStorageBytes(row.docsBytes) : '—'}
        </span>
      ),
    },
    {
      id: 'largestFileBytes',
      label: strings.columns.largestFile,
      defaultVisible: false,
      defaultWidth: 170,
      minWidth: 130,
      sortValue: (row) => row.largestFileBytes,
      render: (row) => (
        <div className="min-w-0">
          <div className="truncate text-body-xs text-foreground" title={row.largestFileName ?? ''}>
            {row.largestFileName ?? '—'}
          </div>
          {row.largestFileBytes > 0 ? (
            <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
              {formatStorageBytes(row.largestFileBytes)}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      id: 'filesCount',
      label: strings.columns.filesCount,
      defaultVisible: true,
      defaultWidth: 68,
      minWidth: 58,
      align: 'end',
      sortValue: (row) => row.filesCount,
      render: (row) => (
        <span className="font-mono text-body-xs text-muted-foreground tabular-nums">
          {row.filesCount}
        </span>
      ),
    },
    {
      id: 'lastUploadAt',
      label: strings.columns.createdAt,
      defaultVisible: false,
      defaultWidth: 150,
      minWidth: 130,
      align: 'end',
      sortValue: (row) => row.lastUploadAt,
      render: (row) => (
        <span className="font-mono text-label-sm text-muted-foreground tabular-nums">
          {row.lastUploadAt ? formatDateTimeShort(row.lastUploadAt) : '—'}
        </span>
      ),
    },
  ];
}

/**
 * Таблица «По сотрудникам» (#1238): клик по строке открывает все файлы сотрудника,
 * клик по цифре «Личные чаты» — сразу срез его личных вложений.
 */
export function StorageUsersView({
  rows,
  isLoading,
  isError,
  onRetry,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  onOpenUserFiles,
  onNotifyUser,
}: {
  rows: StorageUserRow[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  onLoadMore: () => void;
  onOpenUserFiles: (user: StorageUserRow, directOnly: boolean) => void;
  onNotifyUser: (target: { userId: string; displayName: string }) => void;
}) {
  const usersQuery = useUsersList();
  const statusByUserId = useMemo(
    () => new Map((usersQuery.data?.items ?? []).map((u) => [u.id, u.status] as const)),
    [usersQuery.data?.items],
  );
  const columns = useMemo(
    () => buildStorageUserColumns(onOpenUserFiles, statusByUserId),
    [onOpenUserFiles, statusByUserId],
  );

  return (
    <div className="min-h-0 flex-1">
      <DataTable
        viewKey={STORAGE_USERS_VIEW_KEY}
        defs={columns}
        rows={rows}
        rowKey={(row) => row.userId}
        selectable={false}
        isLoading={isLoading}
        isError={isError}
        onRetry={onRetry}
        hasNextPage={hasNextPage}
        isFetchingNextPage={isFetchingNextPage}
        onLoadMore={onLoadMore}
        label={strings.sections.users}
        emptyTitle={strings.empty.users}
        onOpenRow={(row) => onOpenUserFiles(row, false)}
        rowMenu={(row) => [
          {
            id: 'all',
            icon: <Files className="size-4" strokeWidth={1.75} />,
            label: strings.actions.showAllFiles,
            onSelect: () => onOpenUserFiles(row, false),
          },
          {
            id: 'direct',
            icon: <MessageSquare className="size-4" strokeWidth={1.75} />,
            label: strings.actions.showDirectFiles,
            onSelect: () => onOpenUserFiles(row, true),
          },
          ...(isDeactivatedUser(statusByUserId.get(row.userId))
            ? []
            : [
                {
                  id: 'notify',
                  icon: <Bell className="size-4" strokeWidth={1.75} />,
                  label: strings.actions.notifyUser,
                  separatorBefore: true,
                  onSelect: () =>
                    onNotifyUser({ userId: row.userId, displayName: row.displayName }),
                },
              ]),
        ]}
      />
    </div>
  );
}
