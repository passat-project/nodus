import { createStore } from 'zustand/vanilla';

import type { AttachmentPreviewKind } from '@nodus/contracts';

import { createTabScopedStore } from '../lib/tab-scoped-store.js';

/**
 * Стор просмотрщика вложений (#138, #1992): в десктопе изолирован по вкладкам
 * (каждая живая вкладка хранит свой открытый документ/PDF/видео в `TabViewerKeepAliveHost`),
 * в браузере работает как прежний единый singleton.
 */
export interface ViewerTarget {
  fileId: string;
  name: string;
  mime: string;
  size: number;
  /** Подписанная ссылка контента (относительная, same-origin). */
  url: string | null;
  /** Маршрут просмотрщика с сервера (#139). */
  previewKind?: AttachmentPreviewKind;
  /** PDF-копия офисного документа (#139). */
  pdfUrl?: string | null;
  /** Целевая страница PDF (1-based) для прямого перехода из поиска (#1833). */
  initialPage?: number;
}

export interface ViewerState {
  target: ViewerTarget | null;
  /** Кому вернуть фокус после закрытия (#1005). */
  returnFocus: HTMLElement | null;
  open: (target: ViewerTarget) => void;
  close: () => void;
}

/** Текущий фокус документа (в jsdom/без document — null). */
function focusedElement(): HTMLElement | null {
  return typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
}

function createViewerStore() {
  return createStore<ViewerState>((set) => ({
    target: null,
    returnFocus: null,
    open: (target) => set({ target, returnFocus: focusedElement() }),
    close: () => set({ target: null, returnFocus: null }),
  }));
}

export const useViewerStore = createTabScopedStore<ViewerState>(createViewerStore, (store) => {
  store.setState({ target: null, returnFocus: null });
});

/** Принудительно закрывает просмотрщики во ВСЕХ вкладках (например, при смене прав, И1 / Р5). */
export function closeAllTabViewers(): void {
  useViewerStore.forEachTab((store) => {
    if (store.getState().target !== null) {
      store.getState().close();
    }
  });
}
