import { useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { ui, type StorageFileRow, type StorageTopSavedFile } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import { StorageCleanupView } from './storage-cleanup-view.js';
import { StorageDiskHealthDialog } from './storage-disk-health-dialog.js';
import { storageFileColumns } from './storage-file-columns.js';
import { StorageFilesView } from './storage-files-view.js';
import { StorageHeader } from './storage-header.js';
import { StorageNotifyUserDialog } from './storage-notify-dialog.js';
import { StorageOverviewPanel } from './storage-overview-panel.js';
import { StorageSiloStatsDialog } from './storage-silo-stats-dialog.js';
import { buildStorageTrashColumns } from './storage-trash-columns.js';
import { STORAGE_TRASH_VIEW_KEY, StorageTrashView } from './storage-trash-view.js';
import {
  buildStorageUserColumns,
  STORAGE_USERS_VIEW_KEY,
  StorageUsersView,
} from './storage-users-view.js';
import { STORAGE_FILES_VIEW_KEY, useStorageSectionState } from './use-storage-section.js';

const strings = ui.portalSettings.storage;

/**
 * Экран «Настройки портала → Хранилище» (#1238):
 * - верхняя сворачиваемая аналитика (диск, SILO, БД, корзина + 3 графика ECharts);
 * - единая шапка `h-14` с переключателем 5 разделов и URL-синхронизацией фильтров;
 * - штатные таблицы `DataTable` + `BulkIsland` снизу.
 */
export function StorageSection() {
  const s = useStorageSectionState();
  const [externalDetailsFile, setExternalDetailsFile] = useState<StorageFileRow | null>(null);

  const fileCols = useMemo(() => storageFileColumns(), []);
  const trashCols = useMemo(() => buildStorageTrashColumns(), []);
  const userCols = useMemo(
    () => buildStorageUserColumns(s.handleOpenUserFiles),
    [s.handleOpenUserFiles],
  );

  const trashTotalCount =
    s.trashQuery.data?.pages[0]?.totalCount ?? s.overviewQuery.data?.silo.uniqueTrashCount ?? 0;
  const trashTotalBytes =
    s.trashQuery.data?.pages[0]?.totalBytes ??
    s.overviewQuery.data?.silo.reclaimableTrashBytes ??
    0;

  /** Переход из топа экономии в окне SILO к «Сведениям о файле». */
  const handleSelectTopSavedFile = (item: StorageTopSavedFile) => {
    s.setSiloStatsOpen(false);
    const existing = s.fileRows.find((r) => r.id === item.id);
    if (existing) {
      if (s.section !== 'files' && s.section !== 'direct') s.onSection('files');
      setExternalDetailsFile(existing);
      return;
    }
    s.patchSearch({ section: 'files', q: item.name });
  };

  const headerCount =
    s.section === 'files' || s.section === 'direct'
      ? (s.filesQuery.data?.pages[0]?.totalCount ?? s.fileRows.length)
      : s.section === 'users'
        ? (s.usersQuery.data?.pages[0]?.totalCount ?? s.userRows.length)
        : s.section === 'trash'
          ? trashTotalCount
          : null;

  const searchPlaceholder =
    s.section === 'users'
      ? strings.toolbar.searchUsersPlaceholder
      : s.section === 'trash'
        ? strings.toolbar.searchTrashPlaceholder
        : strings.toolbar.searchFilesPlaceholder;

  const headerViewKey =
    s.section === 'files' || s.section === 'direct'
      ? STORAGE_FILES_VIEW_KEY
      : s.section === 'users'
        ? STORAGE_USERS_VIEW_KEY
        : s.section === 'trash'
          ? STORAGE_TRASH_VIEW_KEY
          : undefined;

  const headerDefs =
    s.section === 'files' || s.section === 'direct'
      ? fileCols
      : s.section === 'users'
        ? userCols
        : s.section === 'trash'
          ? trashCols
          : undefined;

  return (
    <div className="@container/storage h-full min-h-0 min-w-0">
      <div
        className={cn(
          'relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden',
          // На широкоформатных экранах (≥1900px) при открытой аналитике — две независимые колонки:
          // слева шапка + таблица на 100% высоты, справа панель аналитики 500px (KPI 2×2 + 3 графика).
          !s.chartsCollapsed && '@[1900px]/storage:flex-row',
        )}
      >
        {/* На <1900px `contents` растворяет обёртку, чтобы Overview (`order-2`) встал между Header и таблицей. */}
        <div
          className={cn(
            'contents',
            !s.chartsCollapsed &&
              '@[1900px]/storage:flex @[1900px]/storage:min-h-0 @[1900px]/storage:min-w-0 @[1900px]/storage:flex-1 @[1900px]/storage:flex-col @[1900px]/storage:overflow-hidden',
          )}
        >
          <div className="order-1 min-w-0 shrink-0">
            <StorageHeader
              section={s.section}
              count={headerCount}
              trashCount={trashTotalCount}
              onSection={s.onSection}
              toolbar={s.toolbarState}
              filterDefs={s.filterDefs}
              builtinPresets={s.builtinPresets}
              searchPlaceholder={searchPlaceholder}
              viewKey={headerViewKey}
              defs={headerDefs as never}
              chartsCollapsed={s.chartsCollapsed}
              onToggleCharts={s.handleToggleCharts}
              onRefresh={() => void s.handleRefresh()}
              isRefreshing={s.reindexMutation.isPending || s.overviewQuery.isFetching}
              extraRight={
                s.section === 'trash' && trashTotalCount > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => s.setEmptyTrashOpen(true)}
                    className="whitespace-nowrap text-danger hover:text-danger"
                  >
                    <Trash2 className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                    {strings.toolbar.emptyTrash}
                  </Button>
                ) : null
              }
            />
          </div>

          <div className="order-3 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {s.section === 'users' ? (
              <StorageUsersView
                rows={s.userRows}
                isLoading={s.usersQuery.isPending && s.userRows.length === 0}
                isError={s.usersQuery.isError}
                onRetry={() => void s.usersQuery.refetch()}
                hasNextPage={s.usersQuery.hasNextPage}
                isFetchingNextPage={s.usersQuery.isFetchingNextPage}
                onLoadMore={() => void s.usersQuery.fetchNextPage()}
                onOpenUserFiles={s.handleOpenUserFiles}
                onNotifyUser={s.setNotifyTarget}
              />
            ) : s.section === 'trash' ? (
              <StorageTrashView
                rows={s.trashRows}
                totalBytes={trashTotalBytes}
                filterResetKey={`${s.search.q ?? ''}|${s.search.reason ?? ''}`}
                isLoading={s.trashQuery.isPending && s.trashRows.length === 0}
                isError={s.trashQuery.isError}
                onRetry={() => void s.trashQuery.refetch()}
                hasNextPage={s.trashQuery.hasNextPage}
                isFetchingNextPage={s.trashQuery.isFetchingNextPage}
                onLoadMore={() => void s.trashQuery.fetchNextPage()}
                emptyDialogOpen={s.emptyTrashOpen}
                onCloseEmptyDialog={() => s.setEmptyTrashOpen(false)}
              />
            ) : s.section === 'cleanup' ? (
              <StorageCleanupView
                summary={s.cleanupQuery.data}
                database={s.overviewQuery.data?.database}
                isLoading={s.cleanupQuery.isPending && !s.cleanupQuery.data}
              />
            ) : (
              <StorageFilesView
                key={s.section}
                viewKey={STORAGE_FILES_VIEW_KEY}
                columns={fileCols}
                rows={s.fileRows}
                filterResetKey={`${s.section}|${s.effectiveSource ?? ''}|${s.search.category ?? ''}|${s.search.ownerId ?? ''}|${s.search.q ?? ''}|${s.search.minBytes ?? ''}|${s.search.olderDays ?? ''}|${s.fileSort}`}
                isLoading={s.filesQuery.isPending && s.fileRows.length === 0}
                isError={s.filesQuery.isError}
                onRetry={() => void s.filesQuery.refetch()}
                hasNextPage={s.filesQuery.hasNextPage}
                isFetchingNextPage={s.filesQuery.isFetchingNextPage}
                onLoadMore={() => void s.filesQuery.fetchNextPage()}
                emptyTitle={s.section === 'direct' ? strings.empty.direct : strings.empty.files}
                serverSort={s.fileSort}
                onServerSortCycle={s.handleCycleFileSort}
                onNotifyUser={s.setNotifyTarget}
                externalDetailsFile={externalDetailsFile}
                onClearExternalDetailsFile={() => setExternalDetailsFile(null)}
              />
            )}
          </div>
        </div>

        <div
          className={cn(
            'order-2 min-w-0 shrink-0',
            !s.chartsCollapsed &&
              '@[1900px]/storage:w-[500px] @[2500px]/storage:w-[880px] @[1900px]/storage:min-h-0 @[1900px]/storage:overflow-y-auto @[1900px]/storage:border-l @[1900px]/storage:border-border/70',
          )}
        >
          <StorageOverviewPanel
            data={s.overviewQuery.data}
            isLoading={s.overviewQuery.isPending}
            collapsed={s.chartsCollapsed}
            activeSource={s.effectiveSource}
            activeCategory={s.search.category}
            onSelectSource={(src) =>
              s.patchSearch({
                section: 'files',
                source: s.search.source === src && s.section === 'files' ? undefined : src,
              })
            }
            onSelectCategory={(cat) =>
              s.patchSearch({
                section: s.section === 'direct' ? 'direct' : 'files',
                category: s.search.category === cat ? undefined : cat,
              })
            }
            onOpenFiles={() =>
              s.patchSearch({
                section: 'files',
                q: undefined,
                reason: undefined,
                ownerId: undefined,
                source: undefined,
                category: undefined,
                minBytes: undefined,
                olderDays: undefined,
              })
            }
            onOpenDiskHealth={() => s.setDiskHealthOpen(true)}
            onOpenSiloStats={() => s.setSiloStatsOpen(true)}
            onOpenTrash={() => s.onSection('trash')}
            onOpenCleanup={() => s.onSection('cleanup')}
          />
        </div>
      </div>

      <StorageDiskHealthDialog
        open={s.diskHealthOpen}
        diskHealth={s.overviewQuery.data?.diskHealth}
        onClose={() => s.setDiskHealthOpen(false)}
      />

      <StorageSiloStatsDialog
        open={s.siloStatsOpen}
        silo={s.overviewQuery.data?.silo}
        onClose={() => s.setSiloStatsOpen(false)}
        onSelectTopFile={handleSelectTopSavedFile}
      />

      <StorageNotifyUserDialog
        target={s.notifyTarget}
        pending={s.notifyMutation.isPending}
        onClose={() => s.setNotifyTarget(null)}
        onSend={(userId, note) => {
          void s.notifyMutation
            .mutateAsync({ userId, note })
            .then(() => {
              toast.success(strings.toasts.notified);
              s.setNotifyTarget(null);
            })
            .catch(() => toast.error(strings.toasts.actionError));
        }}
      />
    </div>
  );
}
