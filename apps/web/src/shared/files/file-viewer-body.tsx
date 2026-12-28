import { lazy, Suspense, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { OfficeSession } from '@nodus/contracts';

import { Spinner } from '@nodus/ui/components/spinner';

import { api as apiFetch } from '../api-client.js';
import { officeKeys, useOfficeConfig, useOfficeSession } from './api.js';
import { useOfficeSessionTheme } from './use-office-session-theme.js';
import { DownloadCard } from './download-card.jsx';
import { MediaViewer } from './media-viewer.jsx';
import { OfficeViewer } from './office-viewer.jsx';
import { TextViewer } from './text-viewer.js';
import { ViewerFullscreenButton } from './viewer-fullscreen-button.js';
import { resolveViewerRoute, type ViewerRoute } from './viewer-registry.js';
import type { ViewerTarget } from './viewer-store.js';

/** Движок PDF (pdf.js, ~0,4 МБ кода) — отдельным чанком по первому
 *  документу (#1051): просмотрщик вложений грузится вместе с каркасами
 *  карточек, и движок уходил в стартовую загрузку каждой страницы. Чанк
 *  прогревается в свободное время (`app/shell/module-warmup.ts`). */
const PdfViewer = lazy(() => import('./pdf-viewer.js').then((m) => ({ default: m.PdfViewer })));

/** Маршрут просмотрщика цели (офис-конфиг сервера + сбой движка) — общий
 *  для тела и шапки модалки: одна точка решения «чем открывать» (#138). */
export function useViewerRoute(
  target: ViewerTarget | null,
  engineFailed: boolean,
): ViewerRoute | null {
  const { data: officeConfig } = useOfficeConfig();
  return useMemo(
    () =>
      target && officeConfig
        ? resolveViewerRoute(target.name, target.mime, target.size, {
            officeEnabled: officeConfig.enabled && !engineFailed,
            maxViewBytes: officeConfig.maxViewBytes,
          })
        : null,
    [target, officeConfig, engineFailed],
  );
}

/**
 * Тело просмотрщика файла (#138 → общий блок #55): маршрут реестра → офис
 * (ONLYOFFICE), PDF (pdf.js), медиа, иначе карточка скачивания; офис при
 * выключенном движке — PDF-копия из конвейера производных (#139). Хосты:
 * модалка `AttachmentViewer` и вкладки карточки письма/конвейер «Новые»
 * (`fit="width"` — страница и скан по ширине панели). Состояние сессии
 * сбрасывается сменой `key` у хоста (новый файл — новый монтаж).
 */
export function FileViewerBody({
  target,
  mode = 'view',
  version = null,
  fit,
  isTabActive = true,
  onEngineError,
  onFullscreen,
}: {
  target: ViewerTarget;
  mode?: 'view' | 'edit';
  /** Конкретная архивная версия офисного документа для просмотра в ONLYOFFICE (#495). */
  version?: number | null;
  /** По ширине панели (вкладки, конвейер); без — нативный масштаб модалки. */
  fit?: 'width';
  /** Активность вкладки (#1992, В1): при `false` медиа-плеер ставит воспроизведение на паузу. */
  isTabActive?: boolean;
  /** Движок ONLYOFFICE упал — хост прячет «Редактировать». */
  onEngineError?: () => void;
  /** «На весь экран» внутри вкладки-файла (у зума вложения); без — кнопки нет. */
  onFullscreen?: () => void;
}) {
  const queryClient = useQueryClient();
  const [engineFailed, setEngineFailed] = useState(false);
  // Битый/пустой PDF (частый побочный артефакт тестовых данных): вместо
  // тупика «Не удалось открыть документ» — карточка скачивания.
  const [pdfFailed, setPdfFailed] = useState(false);
  const [sessionStale, setSessionStale] = useState(0);
  // Во время перезагрузки устаревшей сессии размонтируем старый OfficeViewer до прихода свежего ключа (#1709).
  const [refreshingOutdated, setRefreshingOutdated] = useState(false);
  const route = useViewerRoute(target, engineFailed);
  const sessionTheme = useOfficeSessionTheme(mode);
  const sessionQuery = useOfficeSession(
    target.fileId,
    mode,
    route?.kind === 'office',
    version,
    sessionTheme,
  );

  if (!route) return <PreparingIndicator />;

  const session = sessionQuery.data ?? null;
  const url = target.url;
  // Fallback ONLYOFFICE (#139): движок выключен/лежит — офисный документ
  // открывается PDF-копией из конвейера производных (битриксов паттерн).
  const pdfFallback = route.reason === 'office_disabled' && target.pdfUrl ? target.pdfUrl : null;
  const download = (reason: 'unsupported' | 'too_large' | 'office_disabled', href = url) => (
    <DownloadCard name={target.name} size={target.size} url={href} reason={reason} />
  );

  if (route.kind === 'office') {
    if (sessionQuery.isPending || refreshingOutdated) return <PreparingIndicator />;
    if (sessionQuery.isError || !session || engineFailed) return download('office_disabled');
    // В режиме редактирования не включаем динамический `session.version` в React `key`
    // (forcesave инкрементирует версию на лету), а `sessionTheme` заморожена в `edit`
    // (`useOfficeSessionTheme`), поэтому смена темы портала не перемонтирует редактор (#182, #495, #1652).
    const versionKey = session.mode === 'edit' ? (version ?? 'latest') : session.version;
    const themeKey = session.mode === 'edit' ? 'edit' : sessionTheme;
    return (
      <OfficeViewer
        // Стабильный монтаж (#182): рефечи сессии не перемонтируют редактор —
        // только смена архивной версии/режима, версии/темы в view или явное onOutdated.
        key={`${target.fileId}:${versionKey}:${session.mode}:${themeKey}:${sessionStale}`}
        session={session}
        onOutdated={() => {
          setRefreshingOutdated(true);
          void sessionQuery.refetch().finally(() => {
            setSessionStale((n) => n + 1);
            setRefreshingOutdated(false);
          });
        }}
        onEngineError={() => {
          setEngineFailed(true);
          onEngineError?.();
        }}
        onRequestRefresh={async () => {
          // DS 9.4 просит свежий конфиг — отдаём актуальную сессию сервера.
          const versionParam =
            version !== undefined && version !== null ? `&version=${version}` : '';
          try {
            return await queryClient.fetchQuery({
              queryKey: officeKeys.session(target.fileId, mode, version, sessionTheme),
              queryFn: () =>
                apiFetch<OfficeSession>(
                  `/files/${target.fileId}/office-session?mode=${mode}${versionParam}&theme=${sessionTheme}`,
                ),
              staleTime: 0,
            });
          } catch {
            return null;
          }
        }}
        onFullscreen={onFullscreen}
      />
    );
  }
  if (route.kind === 'pdf') {
    return url && !pdfFailed ? (
      <Suspense fallback={<PreparingIndicator />}>
        <PdfViewer
          url={url}
          fileName={target.name}
          fit={fit}
          initialPage={target.initialPage}
          onFailed={() => setPdfFailed(true)}
          onFullscreen={onFullscreen}
        />
      </Suspense>
    ) : (
      download('unsupported', url)
    );
  }
  if (route.kind === 'media') {
    return url ? (
      <MediaViewer
        url={url}
        mime={target.mime}
        name={target.name}
        fit={fit}
        // Видео во вкладке тоже получает клавиатуру (#1005): ←/→ и пробел —
        // управление роликом, полей ввода в видео-вкладке нет. Документы и
        // картинки по-прежнему не крадут ввод (autoFocus им не нужен).
        autoFocus={!fit || target.mime.startsWith('video/')}
        isTabActive={isTabActive}
        onFullscreen={onFullscreen}
      />
    ) : (
      download('unsupported', null)
    );
  }
  if (route.kind === 'text') {
    return url ? (
      <div className="relative size-full">
        <TextViewer url={url} name={target.name} size={target.size} fit={fit} />
        {onFullscreen ? (
          <ViewerFullscreenButton onClick={onFullscreen} className="absolute top-3 right-3 z-10" />
        ) : null}
      </div>
    ) : (
      download('unsupported', null)
    );
  }
  if (pdfFallback && !pdfFailed) {
    return (
      <Suspense fallback={<PreparingIndicator />}>
        <PdfViewer
          url={pdfFallback}
          fileName={`${target.name}.pdf`}
          fit={fit}
          initialPage={target.initialPage}
          onFailed={() => setPdfFailed(true)}
          onFullscreen={onFullscreen}
        />
      </Suspense>
    );
  }
  return download(route.reason ?? 'unsupported');
}

export function PreparingIndicator() {
  return (
    <div className="grid size-full place-items-center">
      <Spinner className="size-5" />
    </div>
  );
}
