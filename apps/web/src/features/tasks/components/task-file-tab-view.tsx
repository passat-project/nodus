import { Check, Download, Eye, History, Pencil, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isFinalState, ui, type TaskDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useOfficeSession, useOfficeVersions } from '../../../shared/files/api.js';
import { useOfficeSessionTheme } from '../../../shared/files/use-office-session-theme.js';
import { FileViewerBody, useViewerRoute } from '../../../shared/files/file-viewer-body.js';
import type { ViewerTarget } from '../../../shared/files/viewer-store.js';
import { formatBytes, formatDateTime } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';

/**
 * Просмотр и совместное редактирование файла во вкладке карточки задачи (#495, В2, Р6):
 * - для офисных документов на десктопе рисует тонкую полоску `h-9` с компактной кнопкой
 *   версии `vN` (поповер «История версий» с переключением просмотра любой версии прямо в
 *   ONLYOFFICE и скачиванием) и кнопкой «Редактировать / Просмотр» (только для актуальной
 *   версии при `canEdit === true`);
 * - при просмотре архивной версии справа показывается кнопка возврата «К актуальной vN»;
 * - при закрытии задачи по WS режим редактирования автоматически сбрасывается в просмотр.
 */
export function TaskFileTabView({
  task,
  target,
  onFullscreen,
}: {
  task: TaskDetail;
  target: ViewerTarget;
  onFullscreen?: () => void;
}) {
  const isMobile = useIsMobile();
  const isClosed = task.stage ? isFinalState(task.stage.systemState) : false;
  const [editing, setEditing] = useState(false);
  const [engineFailed, setEngineFailed] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
  const [versionsOpen, setVersionsOpen] = useState(false);

  // Закрытие задачи по WS мгновенно переводит вкладку в режим просмотра (Р6).
  useEffect(() => {
    if (isClosed) setEditing(false);
  }, [isClosed]);

  // Смена открытого файла сбрасывает режим, выбранную версию и флаг сбоя движка.
  useEffect(() => {
    setEditing(false);
    setEngineFailed(false);
    setSelectedVersion(null);
    setVersionsOpen(false);
  }, [target.fileId]);

  const route = useViewerRoute(target, engineFailed);
  const isOfficeDesktop = route?.kind === 'office' && !isMobile && !engineFailed;
  const versionsQuery = useOfficeVersions(target.fileId, isOfficeDesktop);
  const versions = versionsQuery.data?.items ?? [];
  const latestVersion = versions[0]?.version ?? null;
  const isViewingHistorical =
    selectedVersion !== null && latestVersion !== null && selectedVersion !== latestVersion;

  const effectiveMode: 'view' | 'edit' =
    isOfficeDesktop && !isClosed && !isViewingHistorical && editing ? 'edit' : 'view';
  const sessionTheme = useOfficeSessionTheme(effectiveMode);
  const sessionQuery = useOfficeSession(
    target.fileId,
    effectiveMode,
    isOfficeDesktop,
    isViewingHistorical ? selectedVersion : null,
    sessionTheme,
  );

  const session = sessionQuery.data ?? null;
  const canEdit = Boolean(session?.canEdit && !isClosed && !isViewingHistorical && !engineFailed);
  const showVersions = versions.length > 1 || canEdit || isViewingHistorical;
  const showToolbar = isOfficeDesktop && (canEdit || versions.length > 1 || isViewingHistorical);
  const activeVersion =
    (isViewingHistorical ? selectedVersion : null) ?? latestVersion ?? session?.version ?? 1;

  return (
    <div className="flex size-full min-h-0 flex-col">
      {showToolbar ? (
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 overflow-hidden border-b border-border px-3">
          <div className="flex min-w-0 shrink-0 items-center gap-1.5">
            {showVersions ? (
              <Popover open={versionsOpen} onOpenChange={setVersionsOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant={isViewingHistorical ? 'secondary' : 'ghost'}
                    size="xs"
                    title={ui.tasks.files.versionsTitle}
                    aria-label={`${ui.tasks.files.versionsTitle} (${ui.tasks.files.versionPrefix}${activeVersion})`}
                    className={cn(
                      'shrink-0 gap-1.5 px-2 text-xs',
                      isViewingHistorical
                        ? 'text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <History
                      className="size-[0.8rem]"
                      strokeWidth={1.75}
                      data-icon="inline-start"
                    />
                    <span className="font-mono tabular-nums">
                      {ui.tasks.files.versionPrefix}
                      {activeVersion}
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 p-2">
                  <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    {ui.tasks.files.versionsTitle}
                  </div>
                  <div className="mt-1 flex max-h-60 flex-col gap-0.5 overflow-y-auto">
                    {versions.map((ver) => {
                      const isLatest = ver.version === latestVersion;
                      const isSelected = ver.version === activeVersion;
                      return (
                        <div
                          key={ver.version}
                          className={cn(
                            'flex items-center justify-between gap-1 rounded-md px-1.5 py-1 text-xs transition-colors',
                            isSelected ? 'bg-accent' : 'hover:bg-accent/60',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setEditing(false);
                              setSelectedVersion(isLatest ? null : ver.version);
                              setVersionsOpen(false);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1 py-0.5 text-left"
                          >
                            <span className="flex size-4 shrink-0 items-center justify-center text-primary">
                              {isSelected ? <Check className="size-4" strokeWidth={2} /> : null}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 font-mono tabular-nums">
                                <span className="font-medium text-foreground">
                                  {ui.tasks.files.versionPrefix}
                                  {ver.version}
                                </span>
                                <span className="text-muted-foreground">·</span>
                                <span className="text-muted-foreground">
                                  {formatBytes(ver.size)}
                                </span>
                                {isLatest ? (
                                  <span className="rounded bg-primary/10 px-1.5 py-0.5 font-sans text-label-xs text-primary">
                                    {ui.tasks.files.versionCurrent}
                                  </span>
                                ) : null}
                              </div>
                              <div className="font-mono text-label-xs text-muted-foreground tabular-nums">
                                {formatDateTime(ver.createdAt)}
                              </div>
                            </div>
                          </button>
                          {ver.url ? (
                            <a
                              href={ver.url}
                              download
                              onClick={(event) => event.stopPropagation()}
                              aria-label={`${ui.tasks.files.versionDownload} ${ver.version}`}
                              title={ui.tasks.files.versionDownload}
                              className="shrink-0 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
                            >
                              <Download className="size-4" strokeWidth={1.75} />
                            </a>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </PopoverContent>
              </Popover>
            ) : null}
          </div>

          {isViewingHistorical && latestVersion !== null ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setSelectedVersion(null)}
              className="shrink-0 gap-1.5 px-2.5 text-xs text-primary hover:text-primary"
            >
              <RotateCcw className="size-[0.8rem]" strokeWidth={1.75} data-icon="inline-start" />
              {ui.tasks.files.backToLatestVersion}{' '}
              <span className="font-mono tabular-nums">
                {ui.tasks.files.versionPrefix}
                {latestVersion}
              </span>
            </Button>
          ) : canEdit ? (
            <Button
              type="button"
              size="xs"
              variant={effectiveMode === 'edit' ? 'secondary' : 'ghost'}
              onClick={() => setEditing((prev) => !prev)}
              className="shrink-0 gap-1.5 px-2.5 text-xs"
            >
              {effectiveMode === 'edit' ? (
                <>
                  <Eye className="size-[0.8rem]" strokeWidth={1.75} data-icon="inline-start" />
                  {ui.tasks.files.viewDocument}
                </>
              ) : (
                <>
                  <Pencil className="size-[0.8rem]" strokeWidth={1.75} data-icon="inline-start" />
                  {ui.tasks.files.editDocument}
                </>
              )}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        <FileViewerBody
          key={`${target.fileId}:${isViewingHistorical ? selectedVersion : 'latest'}:${effectiveMode}`}
          target={target}
          mode={effectiveMode}
          version={isViewingHistorical ? selectedVersion : null}
          fit="width"
          onEngineError={() => {
            setEngineFailed(true);
            setEditing(false);
          }}
          onFullscreen={onFullscreen}
        />
      </div>
    </div>
  );
}
