import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { ArrowLeft, Download, Eye, FileX2, Pencil } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '@nodus/ui/components/empty';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { useAuthStore } from '../auth-store.js';
import { setBrowserDocumentTitleOverride } from '../chat/unread-title.js';
import { isDesktopShell } from '../desktop/desktop-bridge.js';
import { setPortalTabTitle } from '../lib/tab-bridge.js';
import { useIsTabActive, useTabId } from '../lib/tab-context.js';
import { setTabDirty } from '../lib/tab-dirty-registry.js';
import { isTabHiddenInActivity } from '../lib/tab-scoped-store.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { useFileView, useOfficeSession } from './api.js';
import { FileTypeIcon } from './file-type-icon.js';
import { FileViewerBody, PreparingIndicator, useViewerRoute } from './file-viewer-body.js';
import { useOfficeSessionTheme } from './use-office-session-theme.js';
import type { ViewerTarget } from './viewer-store.js';

/** Идентификатор источника грязного состояния вкладки при правке документа на отдельной странице. */
const FILE_PAGE_DIRTY_SOURCE = 'file-page-office-edit';

/**
 * Полноэкранная страница документа в отдельной вкладке (`/files/$fileId`, #2012):
 * рендерится без левой рейки, правой полосы и мягкого островка — только компактная
 * шапка файла и сам просмотрщик на 100% экрана (в браузере — отдельная вкладка
 * браузера; в десктопе — отдельная вкладка под верхней полосой вкладок).
 * Ключ `key={fileId}` сбрасывает локальный режим правки при смене файла по истории.
 */
export function FileViewerPage() {
  const { fileId } = useParams({ strict: false }) as { fileId?: string };
  const search = useSearch({ strict: false }) as { page?: string | number };
  const parsedPage =
    typeof search.page === 'number'
      ? search.page
      : typeof search.page === 'string'
        ? Number.parseInt(search.page, 10)
        : Number.NaN;
  const initialPage = Number.isFinite(parsedPage) && parsedPage > 1 ? parsedPage : undefined;

  if (!fileId) {
    return <FileUnavailableState />;
  }

  return <FileViewerPageContent key={fileId} fileId={fileId} initialPage={initialPage} />;
}

/** Состояние ошибки / отсутствия прав / удалённого файла на странице `/files/$fileId`. */
function FileUnavailableState() {
  const navigate = useNavigate();
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center bg-card p-6">
      <Empty>
        <EmptyMedia variant="icon">
          <FileX2 className="size-5" strokeWidth={1.75} />
        </EmptyMedia>
        <EmptyTitle>{ui.files.documentUnavailableTitle}</EmptyTitle>
        <EmptyDescription>{ui.files.documentUnavailableHint}</EmptyDescription>
        <Button
          type="button"
          variant="ghost"
          size="default"
          onClick={() => void navigate({ to: '/home' })}
        >
          {ui.files.documentOpenHome}
        </Button>
      </Empty>
    </div>
  );
}

/** Внутреннее содержимое страницы документа, привязанное к конкретному `fileId`. */
function FileViewerPageContent({ fileId, initialPage }: { fileId: string; initialPage?: number }) {
  const isMobile = useIsMobile();
  const tabId = useTabId();
  const isTabActive = useIsTabActive();
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [engineFailed, setEngineFailed] = useState(false);

  const fileQuery = useFileView(fileId);
  const file = fileQuery.data ?? null;

  // При смене пользователя, прав или модулей сбрасываем режим редактирования и
  // перепроверяем доступ на сервере (fail-closed, синхронно с TabViewerKeepAliveHost).
  const accessKey = useAuthStore((s) => {
    const u = s.user;
    if (!u) return '';
    return `${u.id}|${u.permissions.join(',')}|${(u.modules ?? []).join(',')}`;
  });
  const prevAccessRef = useRef(accessKey);
  useEffect(() => {
    if (prevAccessRef.current === accessKey) return;
    prevAccessRef.current = accessKey;
    setMode('view');
    void queryClient.invalidateQueries({ queryKey: ['files', fileId] });
  }, [accessKey, fileId, queryClient]);

  // Инвалидируем файловый кэш при реальном размонтировании страницы, чтобы
  // повторное открытие подхватило свежую версию после сохранения ONLYOFFICE.
  const invalidateFile = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['files', fileId] });
  }, [fileId, queryClient]);
  useEffect(() => {
    return () => {
      if (!isTabHiddenInActivity(tabId)) {
        invalidateFile();
      }
    };
  }, [invalidateFile, tabId]);

  const target = useMemo<ViewerTarget | null>(
    () =>
      file
        ? {
            fileId: file.id,
            name: file.name,
            mime: file.mime,
            size: file.size,
            url: file.url,
            previewKind: file.previewKind,
            pdfUrl: file.pdfUrl ?? null,
            ...(initialPage ? { initialPage } : {}),
          }
        : null,
    [file, initialPage],
  );

  const route = useViewerRoute(target, engineFailed);
  const isOfficeEditing = Boolean(target && route?.kind === 'office' && mode === 'edit');

  // Защита вкладки с открытым редактированием ONLYOFFICE от усыпления Sleeping Tabs
  // и случайного закрытия `✕`/`⟳` (#1992): при скрытии в `<Activity>` флаг сохраняется,
  // а при реальном уходе со страницы внутри вкладки снимается. В обычном браузере
  // вешаем локальный `beforeunload` (в десктопе его держит единый DesktopWorkspaceShell).
  useEffect(() => {
    setTabDirty(tabId, FILE_PAGE_DIRTY_SOURCE, isOfficeEditing);
    return () => {
      if (!isTabHiddenInActivity(tabId)) {
        setTabDirty(tabId, FILE_PAGE_DIRTY_SOURCE, false);
      }
    };
  }, [tabId, isOfficeEditing]);

  useEffect(() => {
    if (isDesktopShell() || !isOfficeEditing) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isOfficeEditing]);

  // Заголовок вкладки: в десктопе — сессионный заголовок вкладки (не сбрасывается
  // в cleanup из-за `<Activity>`, сбрасывается `withCurrentUrl` при уходе с URL);
  // в обычном браузере — `document.title` через override, защищённый от `useUnreadTitle`.
  const fileName = file?.name;
  useEffect(() => {
    if (!fileName) return;
    if (isDesktopShell()) {
      setPortalTabTitle(tabId, fileName);
      return;
    }
    setBrowserDocumentTitleOverride(fileName);
    return () => {
      setBrowserDocumentTitleOverride(null);
    };
  }, [fileName, tabId]);

  const sessionTheme = useOfficeSessionTheme(mode);
  const sessionQuery = useOfficeSession(
    target?.fileId ?? null,
    mode,
    route?.kind === 'office',
    null,
    sessionTheme,
  );

  if (fileQuery.isPending) {
    return (
      <div className="flex min-h-0 flex-1 flex-col bg-card">
        <PreparingIndicator />
      </div>
    );
  }

  if (fileQuery.isError || !target) {
    return <FileUnavailableState />;
  }

  const session = sessionQuery.data ?? null;
  const canToggleEdit = !isMobile && route?.kind === 'office' && session?.canEdit === true;
  const downloadUrl = target.url;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-card">
      <header
        data-file-viewer-header=""
        className={cn(
          'flex shrink-0 items-center border-b border-border/70 bg-card',
          isMobile ? 'min-h-12 gap-2 px-2 pt-[env(safe-area-inset-top,0px)]' : 'h-12 gap-3 px-4',
        )}
      >
        {isMobile ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-11 shrink-0"
            onClick={() => window.history.back()}
            aria-label={ui.common.back}
          >
            <ArrowLeft className="size-5" />
          </Button>
        ) : null}

        <FileTypeIcon mime={target.mime} name={target.name} className="size-5 shrink-0" />

        <div className="min-w-0 flex-1">
          <p
            className="truncate text-[15px] leading-tight font-medium text-foreground"
            title={target.name}
          >
            {target.name}
          </p>
          {session ? (
            <p className="font-mono text-xs leading-tight text-muted-foreground tabular-nums">
              {ui.files.versionLabel} {session.version}
              {session.mode === 'view' ? ` · ${ui.files.readingMode}` : ''}
            </p>
          ) : null}
        </div>

        {canToggleEdit ? (
          <Button
            type="button"
            variant={mode === 'edit' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => {
              if (mode === 'edit') invalidateFile();
              setMode((prev) => (prev === 'edit' ? 'view' : 'edit'));
            }}
            className="shrink-0"
          >
            {mode === 'edit' ? (
              <>
                <Eye className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                {ui.files.viewMode}
              </>
            ) : (
              <>
                <Pencil className="size-4" strokeWidth={1.75} data-icon="inline-start" />
                {ui.files.edit}
              </>
            )}
          </Button>
        ) : null}

        {downloadUrl ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                variant="ghost"
                size={isMobile ? 'icon' : 'icon-sm'}
                className={cn(isMobile && 'size-11')}
                aria-label={ui.files.download}
              >
                <a href={downloadUrl} download={target.name}>
                  <Download className={cn(isMobile && 'size-5')} />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>{ui.files.download}</TooltipContent>
          </Tooltip>
        ) : null}
      </header>

      <div className="min-h-0 flex-1">
        <FileViewerBody
          key={`${target.fileId}:${mode}`}
          target={target}
          mode={mode}
          isTabActive={isTabActive}
          onEngineError={() => {
            setEngineFailed(true);
            setMode('view');
          }}
        />
      </div>
    </div>
  );
}
