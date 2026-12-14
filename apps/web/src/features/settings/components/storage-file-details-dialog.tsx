import { Bell, Lock, ShieldAlert, Trash2 } from 'lucide-react';
import { ui, type StorageFileRow, type StorageFileUsage } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { FileTypeIcon } from '../../../shared/files/file-type-icon.js';
import { formatDateTimeShort, formatStorageBytes, plural } from '../../../shared/lib/format.js';
import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { useStorageFileUsagesQuery } from '../api/storage.js';

const strings = ui.portalSettings.storage;

/**
 * Просторное окно «Сведения о файле» (#1238, #1504):
 * - сверху сводка физического файла (тип, реальный вес на диске, дата первой загрузки, число мест);
 * - ниже таблица всех видимых привязок: имя файла, сотрудник, место/контекст, дата,
 *   точечные действия «Уведомить» и «Убрать только эту копию»;
 * - без скачивания и предпросмотра содержимого (приватность В1).
 */
export function StorageFileDetailsDialog({
  file,
  onClose,
  onMoveAllToTrash,
  onMoveSingleCopyToTrash,
  onNotifyUser,
}: {
  file: StorageFileRow | null;
  onClose: () => void;
  onMoveAllToTrash: (file: StorageFileRow) => void;
  onMoveSingleCopyToTrash: (usage: StorageFileUsage, file: StorageFileRow) => void;
  onNotifyUser: (target: { userId: string; displayName: string }) => void;
}) {
  const usagesQuery = useStorageFileUsagesQuery(file?.id ?? null);

  if (!file) return null;

  const usages = usagesQuery.data?.items ?? [];
  const placesCount = usagesQuery.data?.totalCount ?? file.copyCount;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      {/* Префикс sm: обязателен — перебивает дефолтный sm:max-w-sm базового DialogContent. */}
      <DialogContent className="sm:max-w-3xl" aria-describedby={undefined}>
        <div className="flex min-w-0 items-center gap-2.5 pr-8">
          <FileTypeIcon mime={file.mime} className="size-6 shrink-0" />
          <DialogTitle className="min-w-0 truncate">{file.name}</DialogTitle>
        </div>

        <div className="space-y-4 text-sm">
          {/* Верхняя сводка физического файла на диске. */}
          <div className="grid grid-cols-2 gap-4 rounded-xl bg-muted/35 px-4 py-3.5 sm:grid-cols-4">
            <div className="min-w-0">
              <div className="whitespace-nowrap text-label-xs text-muted-foreground">
                {strings.columns.size}
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-semibold text-foreground tabular-nums">
                {formatStorageBytes(file.totalBytes)}
              </div>
              {file.versionsBytes > 0 || file.derivativesBytes > 0 ? (
                <div className="mt-0.5 truncate font-mono text-label-xs text-muted-foreground tabular-nums">
                  {formatStorageBytes(file.size)} + {strings.kpi.siloVersions}{' '}
                  {formatStorageBytes(file.versionsBytes)}
                </div>
              ) : null}
            </div>
            <div className="min-w-0">
              <div className="whitespace-nowrap text-label-xs text-muted-foreground">
                {strings.columns.category}
              </div>
              <div className="mt-1 truncate text-sm font-medium text-foreground">
                {strings.categories[file.category]}
                {file.extension ? (
                  <span className="ml-1 font-mono text-label-xs text-muted-foreground">
                    .{file.extension}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="min-w-0">
              <div className="whitespace-nowrap text-label-xs text-muted-foreground">
                {strings.dialogs.detailsFirstLoaded}
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm text-foreground tabular-nums">
                {formatDateTimeShort(file.createdAt)}
              </div>
            </div>
            <div className="min-w-0">
              <div className="whitespace-nowrap text-label-xs text-muted-foreground">
                {strings.dialogs.detailsPlacesTitle}
              </div>
              <div className="mt-1 whitespace-nowrap font-mono text-sm font-medium text-foreground tabular-nums">
                {placesCount} {plural(placesCount, strings.badges.placesWord)}
              </div>
            </div>
          </div>

          {/* Список всех конкретных загрузок (привязок) этого физического файла. */}
          <div className="space-y-2">
            <NodeLabel label={`${strings.dialogs.detailsPlacesTitle} (${placesCount})`} />

            <div className="overflow-hidden rounded-xl border border-border/70 bg-card">
              <div className="grid grid-cols-[minmax(0,1fr)_2rem_7.5rem_6.5rem_4.25rem] items-center gap-3 border-b border-border/70 px-4 py-2 text-label-xs font-semibold text-muted-foreground uppercase">
                <span className="whitespace-nowrap">{strings.dialogs.detailsUsageNameCol}</span>
                <span aria-hidden />
                <span className="whitespace-nowrap">{strings.dialogs.detailsUsagePlaceCol}</span>
                <span className="whitespace-nowrap text-right">{strings.columns.createdAt}</span>
                <span aria-hidden />
              </div>

              <div className="max-h-72 divide-y divide-border/60 overflow-x-hidden overflow-y-auto">
                {usagesQuery.isPending ? (
                  <div className="space-y-2 p-3">
                    <Skeleton className="h-9 w-full rounded-lg" />
                    <Skeleton className="h-9 w-full rounded-lg" />
                  </div>
                ) : usages.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-muted-foreground">
                    {strings.dialogs.detailsUsageEmpty}
                  </div>
                ) : (
                  usages.map((usage) => {
                    const sourceLabel = strings.sources[usage.source];
                    const showContext =
                      Boolean(usage.contextLabel) &&
                      usage.contextLabel !== sourceLabel &&
                      !(usage.source === 'direct_chat' && usage.contextLabel === 'Личный чат');
                    const ownerTitle = usage.owner.departmentName
                      ? `${usage.owner.displayName} · ${usage.owner.departmentName}`
                      : usage.owner.displayName;
                    return (
                      <div
                        key={usage.id}
                        className="grid grid-cols-[minmax(0,1fr)_2rem_7.5rem_6.5rem_4.25rem] items-center gap-3 px-4 py-2.5 text-body-xs"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-medium text-foreground" title={usage.name}>
                            {usage.name}
                          </div>
                          {usage.locked ? (
                            <span
                              title={strings.badges.officialLockedHint}
                              className="mt-0.5 inline-flex items-center gap-1 whitespace-nowrap text-label-xs text-warning-foreground"
                            >
                              <Lock className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
                              <span>{strings.badges.officialLocked}</span>
                            </span>
                          ) : null}
                        </div>

                        <div
                          className="flex items-center justify-center"
                          title={ownerTitle}
                          aria-label={ownerTitle}
                        >
                          <PersonAvatar
                            name={usage.owner.displayName}
                            avatarUrl={usage.owner.avatarUrl}
                            className="size-6 shrink-0"
                            decorative
                          />
                        </div>

                        <div className="min-w-0">
                          <div className="truncate text-foreground" title={sourceLabel}>
                            {sourceLabel}
                          </div>
                          {showContext ? (
                            <div
                              className="truncate text-label-xs text-muted-foreground"
                              title={usage.contextLabel ?? undefined}
                            >
                              {usage.contextLabel}
                            </div>
                          ) : null}
                        </div>

                        <span className="whitespace-nowrap text-right font-mono text-label-xs text-muted-foreground tabular-nums">
                          {formatDateTimeShort(usage.createdAt)}
                        </span>

                        <div className="flex shrink-0 items-center justify-end gap-0.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="size-8"
                            title={strings.actions.notifyUser}
                            aria-label={strings.actions.notifyUser}
                            onClick={() =>
                              onNotifyUser({
                                userId: usage.owner.id,
                                displayName: usage.owner.displayName,
                              })
                            }
                          >
                            <Bell className="size-4" strokeWidth={1.75} />
                          </Button>
                          {!usage.locked && placesCount > 1 ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="size-8 text-danger hover:text-danger"
                              title={strings.actions.removeSingleCopy}
                              aria-label={strings.actions.removeSingleCopy}
                              onClick={() => {
                                onMoveSingleCopyToTrash(usage, file);
                                onClose();
                              }}
                            >
                              <Trash2 className="size-4" strokeWidth={1.75} />
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2 rounded-lg bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
            {file.locked ? (
              <>
                <Lock className="mt-0.5 size-4 shrink-0 text-warning" strokeWidth={1.75} />
                <span>{strings.badges.officialLockedHint}</span>
              </>
            ) : (
              <>
                <ShieldAlert className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
                <span>{strings.dialogs.detailsPrivacyNote}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {ui.common.close}
          </Button>
          {!file.locked ? (
            <Button
              variant="destructive"
              onClick={() => {
                onMoveAllToTrash(file);
                onClose();
              }}
            >
              {placesCount > 1 ? strings.actions.moveAllToTrash : strings.actions.moveToTrash}
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
