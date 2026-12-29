import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { useViewerStore, type ViewerTarget } from './viewer-store.js';

/** Дополнительные параметры открытия вложения (новая или фоновая вкладка, #2012). */
export interface ViewerOpenOptions {
  /** Открыть документ в отдельной вкладке `/files/$fileId` вместо слайдера (колёсико / Ctrl / Cmd / Shift). */
  newTab?: boolean;
  /** При `newTab: true` — открыть в фоне без увода фокуса (средний клик колёсиком). */
  background?: boolean;
}

/** Хост просмотра вложений: глобальная модалка приложения, встроенный
 *  хост карточки (вкладки правой зоны задачи) или хост мессенджера (новая вкладка).
 *  Открытие внутри карточки не должно всплывать модалкой поверх неё — контекст
 *  перехватывает клики вложений (карточки сообщений, витрина «О задаче», файлы результата).
 *  Исключение — видео (#787, #495): всегда уходит в полноэкранный «кинозал»
 *  `VideoPlayerView`, а не зажимается в узкой боковой вкладке карточки.
 *  `embedded` — хост показал файл внутри текущей карточки: окно-список витрины закрывается. */
export interface ViewerHost {
  open: (target: ViewerTarget, options?: ViewerOpenOptions) => void;
  embedded: boolean;
}

const ViewerHostContext = createContext<ViewerHost | null>(null);

export function ViewerHostProvider({
  open,
  embedded = true,
  children,
}: {
  open: (target: ViewerTarget, options?: ViewerOpenOptions) => void;
  /** Закрывать ли витрину файлов при открытии (true для внутренних вкладок карточек, false для мессенджера). */
  embedded?: boolean;
  children: ReactNode;
}) {
  const openGlobal = useViewerStore((s) => s.open);
  const value = useMemo<ViewerHost>(
    () => ({
      open: (target, options) => {
        if (target.mime.startsWith('video/') && target.url) {
          openGlobal(target);
          return;
        }
        if (options) open(target, options);
        else open(target);
      },
      embedded,
    }),
    [embedded, open, openGlobal],
  );
  return <ViewerHostContext.Provider value={value}>{children}</ViewerHostContext.Provider>;
}

/** Открыть вложение: ближайший `ViewerHostProvider`, иначе — общая модалка. */
export function useViewerHost(): ViewerHost {
  const host = useContext(ViewerHostContext);
  const openGlobal = useViewerStore((s) => s.open);
  return host ?? { open: (target) => openGlobal(target), embedded: false };
}
