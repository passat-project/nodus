import { createContext, useContext, useMemo, type ReactNode } from 'react';

import { useViewerStore, type ViewerTarget } from './viewer-store.js';

/** Хост просмотра вложений: глобальная модалка приложения или встроенный
 *  хост карточки (вкладки правой зоны задачи). Открытие внутри карточки не
 *  должно всплывать модалкой поверх неё — контекст перехватывает клики
 *  вложений (карточки сообщений, витрина «О задаче», файлы результата).
 *  Исключение — видео (#787, #495): всегда уходит в полноэкранный «кинозал»
 *  `VideoPlayerView`, а не зажимается в узкой боковой вкладке карточки.
 *  `embedded` — хост показал файл у себя: окно-список витрины закрывается. */
export interface ViewerHost {
  open: (target: ViewerTarget) => void;
  embedded: boolean;
}

const ViewerHostContext = createContext<ViewerHost | null>(null);

export function ViewerHostProvider({
  open,
  children,
}: {
  open: (target: ViewerTarget) => void;
  children: ReactNode;
}) {
  const openGlobal = useViewerStore((s) => s.open);
  const value = useMemo<ViewerHost>(
    () => ({
      open: (target) => {
        if (target.mime.startsWith('video/') && target.url) {
          openGlobal(target);
          return;
        }
        open(target);
      },
      embedded: true,
    }),
    [open, openGlobal],
  );
  return <ViewerHostContext.Provider value={value}>{children}</ViewerHostContext.Provider>;
}

/** Открыть вложение: встроенный хост карточки, иначе — общая модалка. */
export function useViewerHost(): ViewerHost {
  const host = useContext(ViewerHostContext);
  const openGlobal = useViewerStore((s) => s.open);
  return host ?? { open: openGlobal, embedded: false };
}
