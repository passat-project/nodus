import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Download, ExternalLink, Pencil, X } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { Button } from '@nodus/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';

import { useOfficeSession } from './api.js';
import { openDocumentInNewTab } from './open-file-tab.js';
import { useOfficeSessionTheme } from './use-office-session-theme.js';
import { FileViewerBody, useViewerRoute } from './file-viewer-body.jsx';
import { consumeEscape, isEscapePassthrough } from '../lib/overlay-layers.js';
import { useCloseOnSectionChange } from '../lib/close-on-section-change.js';
import { useTabId } from '../lib/tab-context.js';
import { setTabDirty } from '../lib/tab-dirty-registry.js';
import { useViewerStore } from './viewer-store.js';
import { VideoPlayerView } from './video-player-view.js';
import { shellPanelHeight } from '../desktop/desktop-bridge.js';
import { useIsMobile } from '../lib/use-mobile.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Модалка-обёртка просмотрщика вложений (#138): шапка (имя, версия,
 * «Скачать», «Редактировать» по праву) + общее тело `FileViewerBody`
 * (офис → ONLYOFFICE, PDF → pdf.js, медиа → нативно, прочее → скачивание;
 * то же тело — во вкладках карточки письма, #55).
 * Один вьюер на приложение (стор), портал z-[80], Esc/задник закрывают,
 * фокус возвращается источнику. Спека: «как в Битриксе» — просмотр
 * встроенным редактором, правка отдельным режимом.
 *
 * Геометрия окна = канон карточек сущностей (ADR-0009): рама с зазорами
 * периметра 8css, верх — под строкой панели оболочки (в браузере — от края
 * окна; shellPanelHeight), правый край у левого края служебной полосы
 * (app-shell передаёт ширину полосы вместе с её правым отступом — общие
 * константы слою shared недоступны), скругление карточки, transition-[right]
 * синхронно с полосой.
 *
 * Видео исключение (#787, решение владельца 11.11.2026): открывается в
 * «кинозале» `VideoPlayerView` — тёмный экран с плеером и тонкой строкой
 * (имя, «Скачать», закрыть); шапка карточки с версией и правкой — хром
 * документов, плееру она не нужна.
 */
export function AttachmentViewer({
  stripW = 0,
  manageSectionClose = true,
  isTabActive = true,
}: {
  stripW?: number;
  /** В десктопе `TabViewerKeepAliveHost` сам отслеживает смену раздела вкладки (Р5 #1992). */
  manageSectionClose?: boolean;
  /** Признак активной вкладки: при `false` видео/аудио ставятся на паузу, Esc игнорируется. */
  isTabActive?: boolean;
}) {
  const isMobile = useIsMobile();
  const tabId = useTabId();
  const portalContainer = usePortalContainer();
  const target = useViewerStore((s) => s.target);
  const close = useViewerStore((s) => s.close);
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [engineFailed, setEngineFailed] = useState(false);

  // Свежесть файловых запросов (#182): после сохранения/закрытия версии
  // подхватываются без F5 — инвалидация обоих режимов сессии цели.
  const invalidateFile = useCallback(() => {
    const fileId = useViewerStore.forTab(tabId).getState().target?.fileId;
    if (fileId) void queryClient.invalidateQueries({ queryKey: ['files', fileId] });
  }, [queryClient, tabId]);
  const closeWithInvalidate = useCallback(() => {
    invalidateFile();
    close();
  }, [close, invalidateFile]);

  // Сброс режима при открытии новой цели.
  useEffect(() => {
    setMode('view');
    setEngineFailed(false);
  }, [target?.fileId]);

  const route = useViewerRoute(target, engineFailed);
  const isOfficeEditing = target !== null && route?.kind === 'office' && mode === 'edit';

  // Редактирование ONLYOFFICE защищает вкладку от усыпления Sleeping Tabs и
  // запрашивает подтверждение при `✕`/`⟳`. Сам `AttachmentViewer` монтируется вне
  // `<Activity>` (в `TabViewerKeepAliveHost` / `AppShell`), поэтому его unmount всегда
  // означает реальное закрытие документа (в т.ч. фоновое `closeAllTabViewers`) — сбрасываем безусловно (Р9, #1992).
  useEffect(() => {
    setTabDirty(tabId, 'office-edit', isOfficeEditing);
    return () => {
      setTabDirty(tabId, 'office-edit', false);
    };
  }, [tabId, isOfficeEditing]);
  const sessionTheme = useOfficeSessionTheme(mode);
  // Та же сессия, что у тела (кэш TanStack Query): версия, тема и право правки.
  const sessionQuery = useOfficeSession(
    target?.fileId ?? null,
    mode,
    route?.kind === 'office',
    null,
    sessionTheme,
  );

  const closeOnEsc = useCallback(
    (event: KeyboardEvent) => {
      // Верхний слой (Radix-поповер/меню) уже погасил Esc — его ход первый:
      // иначе один Esc закрывал бы и меню, и весь просмотр.
      if (event.defaultPrevented && !isEscapePassthrough(event)) return;
      if (event.key === 'Escape') {
        // Полноэкранный режим гасит сначала сам браузер: Esc там — его
        // действие, страница может получить нажатие раньше. Закрывать
        // просмотр с первого Esc — значит выбросить файл вместо выхода из
        // полного экрана; второй Esc закроет уже нормально.
        if (document.fullscreenElement) return;
        // Один Esc = один слой (канон, как у лайтбокса): гасим событие, чтобы
        // карточка сущности под плеером не закрылась тем же нажатием — первый
        // Esc закрывает только вьюер, второй уже карточку (#1021).
        consumeEscape(event);
        event.preventDefault();
        event.stopPropagation();
        closeWithInvalidate();
      }
    },
    [closeWithInvalidate],
  );

  useEffect(() => {
    if (!target || !isTabActive) return;
    // Фиксируем элемент возврата фокуса локально, чтобы `close()` мог сразу обнулить `returnFocus` в сторе (#1709).
    const focusTarget = useViewerStore.forTab(tabId).getState().returnFocus;
    document.addEventListener('keydown', closeOnEsc);
    return () => {
      document.removeEventListener('keydown', closeOnEsc);
      if (useViewerStore.forTab(tabId).getState().target === null) {
        focusTarget?.focus?.();
      }
    };
  }, [target, isTabActive, tabId, closeOnEsc]);

  if (!target || !route) {
    return manageSectionClose ? <SectionCloseGuard active={false} onClose={close} /> : null;
  }

  // Видео — кинозал (#787): без карточки файла; без ссылки на контент
  // падать в тело с карточкой скачивания (как раньше).
  if (target.mime.startsWith('video/') && target.url) {
    return (
      <>
        {manageSectionClose ? <SectionCloseGuard active onClose={close} /> : null}
        <VideoPlayerView
          key={target.fileId}
          url={target.url}
          name={target.name}
          isTabActive={isTabActive}
          onClose={closeWithInvalidate}
        />
      </>
    );
  }

  const session = sessionQuery.data ?? null;
  // Редактирование ONLYOFFICE — только на компьютере (#1283): на телефоне
  // доступен просмотр (PDF/изображения/текст) и скачивание.
  const canSwitchToEdit =
    !isMobile && route.kind === 'office' && mode === 'view' && session?.canEdit === true;
  const canOpenInNewTab =
    !isMobile &&
    (route.kind === 'office' ||
      route.kind === 'pdf' ||
      route.kind === 'text' ||
      route.reason === 'office_disabled');
  const downloadUrl = target.url;

  // Верхняя кромка окна = канон карточек: на мобильном — от самого верха (0),
  // на десктопе — зазор 8css + высота панели оболочки.
  const frameTop = isMobile ? 0 : uiPx(8) + shellPanelHeight();
  return (
    <>
      {manageSectionClose ? <SectionCloseGuard active onClose={close} /> : null}
      {createPortal(
        <div
          className="pointer-events-none fixed inset-0 z-[80]"
          data-slot="dialog-content"
          role="dialog"
          aria-modal="true"
          aria-label={ui.files.viewerTitle}
        >
          <div
            className="pointer-events-auto absolute inset-x-0 bottom-0 bg-background/80"
            style={{ top: frameTop }}
            onClick={closeWithInvalidate}
          />
          <div
            className={cn(
              'pointer-events-auto absolute flex flex-col overflow-hidden bg-card transition-[right] duration-200',
              isMobile
                ? 'inset-0 rounded-none border-0 shadow-none'
                : 'bottom-2 left-2 rounded-2xl border shadow-xl',
            )}
            style={isMobile ? undefined : { top: frameTop, right: stripW }}
          >
            <header
              className={cn(
                'flex shrink-0 items-center border-b',
                isMobile
                  ? 'min-h-14 gap-2 px-2 pt-[env(safe-area-inset-top,0px)]'
                  : 'h-14 gap-3 px-4',
              )}
            >
              {isMobile ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11 shrink-0"
                  onClick={closeWithInvalidate}
                  aria-label={ui.common.back}
                >
                  <ArrowLeft className="size-5" />
                </Button>
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="truncate text-[15px] font-medium" title={target.name}>
                  {target.name}
                </p>
                {session ? (
                  <p className="text-[12px] text-muted-foreground">
                    {ui.files.versionLabel} {session.version}
                    {session.mode === 'view' ? ` · ${ui.files.readingMode}` : ''}
                  </p>
                ) : null}
              </div>
              {canSwitchToEdit ? (
                <Button variant="outline" size="sm" onClick={() => setMode('edit')}>
                  <Pencil />
                  {ui.files.edit}
                </Button>
              ) : null}
              {canOpenInNewTab ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={ui.files.openInNewTab}
                      onClick={() => {
                        if (openDocumentInNewTab(target)) closeWithInvalidate();
                      }}
                    >
                      <ExternalLink />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>{ui.files.openInNewTab}</TooltipContent>
                </Tooltip>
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
              {!isMobile ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={closeWithInvalidate}
                  aria-label={ui.files.close}
                  autoFocus
                >
                  <X />
                </Button>
              ) : null}
            </header>

            <div className="min-h-0 flex-1">
              <FileViewerBody
                key={`${target.fileId}:${mode}`}
                target={target}
                mode={mode}
                isTabActive={isTabActive}
                onEngineError={() => setEngineFailed(true)}
              />
            </div>
          </div>
        </div>,
        portalContainer ?? document.body,
      )}
    </>
  );
}

/** Браузерный сторож закрытия вьюера при уходе из раздела (в десктопе заменён подпиской слота). */
function SectionCloseGuard({ active, onClose }: { active: boolean; onClose: () => void }) {
  useCloseOnSectionChange(active, onClose);
  return null;
}
