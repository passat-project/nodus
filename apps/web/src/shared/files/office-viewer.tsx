import { useEffect, useRef, useState } from 'react';
import type { Config, DocEditor } from '@onlyoffice/doceditor-types';
import { ui, type OfficeSession } from '@nodus/contracts';

import { Spinner } from '@nodus/ui/components/spinner';

import { ViewerFullscreenButton } from './viewer-fullscreen-button.js';

declare global {
  interface Window {
    /** api.js экспортирует ОБЪЕКТ с конструктором: new DocsAPI.DocEditor(...). */
    DocsAPI?: { DocEditor: new (id: string, config: Config) => DocEditor };
  }
}

/** Таймаут загрузки скрипта `api.js` DocumentServer (защита от вечного спиннера, #1709). */
const DOCS_API_LOAD_TIMEOUT_MS = 18_000;

/** Единственная загрузка api.js на приложение (тот же origin — DS проксируется
 *  корневыми путями: nginx в проде, vite-прокси в dev/песочнице, #138). */
let docsApiPromise: Promise<void> | null = null;

export function loadDocsApi(): Promise<void> {
  if (typeof window !== 'undefined' && window.DocsAPI?.DocEditor) return Promise.resolve();
  if (docsApiPromise) return docsApiPromise;
  docsApiPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/web-apps/apps/api/documents/api.js';
    script.async = true;

    let settled = false;
    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
      script.remove();
      // Сбрасываем кэш, чтобы следующая попытка могла загрузить скрипт после рестарта DS (#1709).
      docsApiPromise = null;
      reject(new Error(reason));
    };

    const timer = window.setTimeout(() => fail('DocsAPI load timeout'), DOCS_API_LOAD_TIMEOUT_MS);

    script.onload = () => {
      if (settled) return;
      if (window.DocsAPI?.DocEditor) {
        settled = true;
        window.clearTimeout(timer);
        resolve();
        return;
      }
      fail('DocsAPI missing after script load');
    };
    script.onerror = () => fail('DocsAPI failed to load');
    document.head.appendChild(script);
  });
  return docsApiPromise;
}

/**
 * Хост редактора ONLYOFFICE (#138): сессия собрана и подписана сервером —
 * document/editorConfig передаются ДОСЛОВНО (JWT проверяет целостность),
 * клиент добавляет только отображение (type/width/height) и события.
 * onOutdatedVersion — документ пересохранён: наверх (пересоздание сессии).
 *
 * Стабильность монтажа (#182, репро владельца 02.10): редактор живёт под
 * СВОИМ документ-ключом и режимом — внешние рефечи сессии (ws-инвалидации,
 * переходы dirty→clean DS) обновляют ТОЛЬКО шапку (version из query),
 * редактор не пересоздаётся: DS шлёт changed=false после КАЖДОЙ синхронизации
 * правок (не сохранение версии) — пересоздание на них давало белый экран
 * «перезагрузки страницы» на каждую букву покоя. Пересоздание — только при
 * реальной смене ключа (новая версия по onOutdated) или режима view/edit.
 */
export function OfficeViewer({
  session,
  onOutdated,
  onEngineError,
  onRequestRefresh,
  onFullscreen,
}: {
  session: OfficeSession;
  onOutdated: () => void;
  onEngineError: () => void;
  /** DS 9.4 onRequestRefreshFile: движок просит свежий конфиг сессии —
   * refreshFile обновляет документ БЕЗ перезагрузки редактора (замена
   * тоста «Версия файла была изменена», репро владельца 02.10). */
  onRequestRefresh: () => Promise<OfficeSession | null>;
  /** «На весь экран» во вкладке-файле (у нижнего зума ONLYOFFICE). */
  onFullscreen?: () => void;
}) {
  // УНИКАЛЬНЫЙ id на каждый запуск эффекта: DocsAPI держит реестр редакторов по
  // id плейсхолдера и заменяет `<div id>` на `<iframe>` через `replaceChild`.
  // В React 19 `<Activity>` повторный запуск эффекта на том же `id` молча зависал
  // на вечной загрузке (репро 29.09, #1992) — поэтому создаём императивный
  // дочерний `<div id={freshId}>` внутри стабильной обёртки `wrapperRef`.
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<DocEditor | null>(null);
  const hasMountedOnceRef = useRef(false);
  const [ready, setReady] = useState(false);
  const handlers = useRef({ onOutdated, onEngineError, onRequestRefresh });
  handlers.current = { onOutdated, onEngineError, onRequestRefresh };
  // Сессия монтажа: редактор создаётся ОДИН раз на монтировку компонента
  // (реакт-ключ над ним — fileId+режим+sessionStale); рефечи того же файла
  // (ws, повторные fetch) приносят новый объект — редактор НЕ пересоздаётся.
  const mountedSession = useRef(session);
  mountedSession.current = session;

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const isReattach = hasMountedOnceRef.current;
    hasMountedOnceRef.current = true;
    const holderId = `oo-editor-${Math.random().toString(36).slice(2, 10)}`;
    const placeholder = document.createElement('div');
    placeholder.id = holderId;
    placeholder.className = 'size-full';
    wrapper.replaceChildren(placeholder);

    let cancelled = false;
    setReady(false);
    // При повторной активации после скрытия `<Activity>` обязательно ревалидируем сессию
    // fail-closed (#1992): при отказе сервера (401/403/404 после отзыва доступа) НЕ откатываемся
    // на устаревший JWT `mountedSession.current`, а переводим просмотрщик в состояние ошибки.
    const sessionPromise = isReattach
      ? handlers.current.onRequestRefresh().then((fresh) => {
          if (!fresh) throw new Error('Office session refresh denied');
          return fresh;
        })
      : Promise.resolve(mountedSession.current);

    Promise.all([loadDocsApi(), sessionPromise])
      .then(([, initial]) => {
        if (cancelled || !window.DocsAPI?.DocEditor) {
          if (!cancelled) throw new Error('DocsAPI missing');
          return;
        }
        // document/editorConfig идут с сервера дословно (JWT целостности);
        // каст — только типы: контракты держат строки, DocEditor-типы — union.
        const config: Config = {
          type: 'desktop',
          width: '100%',
          height: '100%',
          document: initial.document as unknown as Config['document'],
          documentType: initial.documentType,
          editorConfig: initial.editorConfig as unknown as Config['editorConfig'],
          token: initial.token,
          events: {
            onDocumentReady: () => {
              if (cancelled) return;
              setReady(true);
            },
            onError: (event) => {
              if (cancelled) return;
              console.error(
                '[office-viewer] onError',
                JSON.stringify(event?.data ?? event).slice(0, 300),
              );
              handlers.current.onEngineError();
            },
            // Легаси (DS < 9.4): документ пересохранён — перемонтируем сессию.
            onOutdatedVersion: () => {
              if (cancelled) return;
              handlers.current.onOutdated();
            },
            // DS 9.4: ключ сессии уже использовался для сохранения → движок
            // сам просит свежий конфиг; refreshFile обновляет документ без
            // тоста «Версия файла была изменена» и без перезагрузки.
            onRequestRefreshFile: () => {
              if (cancelled) return;
              void handlers.current
                .onRequestRefresh()
                .then((fresh) => {
                  if (cancelled || !fresh || !editorRef.current) return;
                  editorRef.current.refreshFile({
                    document: fresh.document as unknown as Config['document'],
                    documentType: fresh.documentType,
                    editorConfig: fresh.editorConfig as unknown as Config['editorConfig'],
                    token: fresh.token,
                  });
                })
                .catch(() => undefined);
            },
          },
        };
        editorRef.current = new window.DocsAPI.DocEditor(holderId, config);
        // Оверлей закрывает только ожидание api.js: конструктор отработал —
        // дальше у DS свой лоадер в плейсхолдере, а его диалоги (кодировка
        // TXT, разделитель CSV) обязаны быть видимы. Детект «появился iframe»
        // ненадёжен (структура DOM api.js различается между сценариями —
        // репро 29.09: диалог CSV оставался под оверлеем).
        setReady(true);
      })
      .catch((error) => {
        console.error('[office-viewer] init failed holder=' + holderId, error);
        if (!cancelled) handlers.current.onEngineError();
      });
    return () => {
      cancelled = true;
      // destroyEditor гасит iframe и каналы ко-эдитинга; try/catch защищает unmount React (#1709).
      try {
        editorRef.current?.destroyEditor();
      } catch {
        // Игнорируем сбой внутреннего скрипта при размонтировании.
      }
      editorRef.current = null;
      wrapper.replaceChildren();
    };
    // Реакт-ключ над компонентом управляет перемонтированием при смене файла/режима (#182).
  }, []);

  return (
    <div className="relative size-full">
      <div ref={wrapperRef} className="size-full" />
      {onFullscreen ? (
        <ViewerFullscreenButton onClick={onFullscreen} className="absolute right-3 bottom-9 z-10" />
      ) : null}
      {!ready ? (
        <div className="absolute inset-0 grid place-items-center bg-card">
          <div className="flex items-center gap-3 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            {ui.files.officePreparing}
          </div>
        </div>
      ) : null}
    </div>
  );
}
