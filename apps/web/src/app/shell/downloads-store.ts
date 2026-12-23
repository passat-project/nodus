import { create } from 'zustand';
import {
  DOWNLOADS_REGISTRY_LIMIT,
  type DownloadEntry,
  type DownloadProgressEvent,
  type DownloadStartedEvent,
} from '@nodus/contracts';

import {
  desktopDownloadOpen,
  desktopDownloadReveal,
  desktopDownloadsClear,
  desktopDownloadsList,
  isDesktopShell,
  registerDownloadProgressListener,
  registerDownloadStartedListener,
  registerDownloadsListener,
  type DesktopDownloadOpenResult,
} from '../../shared/desktop/desktop-bridge.js';
import { registerSessionReset } from '../../shared/session-reset.js';

/** Автоскрытие компактного уведомления после завершения загрузки (#1104, #1358). */
export const DOWNLOAD_TOAST_HIDE_MS = 2000;

/** Активное скачивание в процессе (между `download-started` и `download-finished`). */
export interface ActiveDownload {
  /** Идентификатор загрузки (uuid v4 из Rust). */
  id: string;
  /** Имя скачиваемого файла. */
  fileName: string;
  /** Процент 0..100; null — размер ещё неизвестен (неопределённый прогресс). */
  percent: number | null;
}

/** Режим единой панели «Загрузки»: закрыта · компактное автоуведомление · полный список. */
export type DownloadsPanelMode = 'closed' | 'toast' | 'list';

interface DownloadsState {
  /** Завершённые загрузки (новые первыми, до DOWNLOADS_REGISTRY_LIMIT). */
  entries: DownloadEntry[];
  /** Стартовый список из моста уже прочитан (исключает вспышку пустоты). */
  ready: boolean;
  /** Текущие активные загрузки в процессе. */
  active: ActiveDownload[];
  /** Текущий режим единой панели «Загрузки». */
  panelMode: DownloadsPanelMode;
  /** Идентификаторы свежих загрузок текущей серии для компактного режима `'toast'`. */
  toastIds: string[];
  /** Курсор наведён на панель: автоскрытие в режиме `'toast'` на паузе. */
  hovered: boolean;
  /** Смонтирован ли хост панели внутри AppShell (по углу `[data-soft-frame]`). */
  frameHostMounted: boolean;
  /** Переключить полный список по клику на кнопку `↓`. */
  toggleList: () => void;
  /** Перейти из компактного уведомления в полный список «Все загрузки». */
  openList: () => void;
  /** Закрыть панель (клик мимо / Esc / повторный клик `↓`). */
  close: () => void;
  /** Пауза/возобновление автоскрытия при наведении курсора на панель. */
  setHovered: (hovered: boolean) => void;
  /** Зарегистрировать или снять хост панели у `[data-soft-frame]`. */
  setFrameHostMounted: (mounted: boolean) => void;
  /** Очистить историю списка (файлы на диске не затрагиваются). */
  clearHistory: () => Promise<void>;
  /** Показать скачанный файл в проводнике по идентификатору записи (W15-09). */
  reveal: (id: string) => Promise<boolean>;
  /** Открыть скачанный файл системным приложением по идентификатору записи (W15-09). */
  openFile: (id: string) => Promise<DesktopDownloadOpenResult>;
}

let autoHideTimer: ReturnType<typeof setTimeout> | undefined;
let bridgeWired = false;
let bridgeCleanups: Array<() => void> = [];
/** Счётчик поколений сессии для отсечения устаревших in-flight ответов IPC (#1709). */
let sessionGen = 0;

/** Отменить запланированное автоскрытие компактного уведомления. */
function clearAutoHide(): void {
  if (autoHideTimer !== undefined) {
    clearTimeout(autoHideTimer);
    autoHideTimer = undefined;
  }
}

/** Запланировать автоскрытие, если панель в режиме `'toast'`, активных загрузок нет и курсор снят. */
function scheduleAutoHide(): void {
  clearAutoHide();
  const s = useDownloadsStore.getState();
  if (s.panelMode !== 'toast' || s.hovered || s.active.length > 0) return;
  autoHideTimer = setTimeout(() => {
    autoHideTimer = undefined;
    const cur = useDownloadsStore.getState();
    if (cur.panelMode === 'toast' && !cur.hovered && cur.active.length === 0) {
      useDownloadsStore.setState({ panelMode: 'closed', toastIds: [] });
    }
  }, DOWNLOAD_TOAST_HIDE_MS);
}

/** Обработать старт загрузки от моста. */
function onDownloadStarted(event: DownloadStartedEvent): void {
  clearAutoHide();
  useDownloadsStore.setState((state) => {
    const active = [
      { id: event.id, fileName: event.fileName, percent: null },
      ...state.active.filter((item) => item.id !== event.id),
    ];
    const toastIds = [event.id, ...state.toastIds.filter((id) => id !== event.id)].slice(0, 3);
    const panelMode: DownloadsPanelMode = state.panelMode === 'list' ? 'list' : 'toast';
    return { active, toastIds, panelMode };
  });
}

/** Обработать живой процент загрузки (точечное обновление без перемонтирования DOM). */
function onDownloadProgress(event: DownloadProgressEvent): void {
  useDownloadsStore.setState((state) => {
    const idx = state.active.findIndex((item) => item.id === event.id);
    if (idx === -1) return state;
    if (state.active[idx]?.percent === event.percent) return state;
    const active = state.active.slice();
    active[idx] = { ...active[idx]!, percent: event.percent };
    return { active };
  });
}

/** Обработать завершение загрузки от моста: перенос в реестр, вспышка галочки и автоскрытие. */
function onDownloadFinished(entry: DownloadEntry): void {
  useDownloadsStore.setState((state) => {
    const active = state.active.filter((item) => item.id !== entry.id);
    const entries = [entry, ...state.entries.filter((e) => e.id !== entry.id)].slice(
      0,
      DOWNLOADS_REGISTRY_LIMIT,
    );
    const toastIds = [entry.id, ...state.toastIds.filter((id) => id !== entry.id)].slice(0, 3);
    const panelMode: DownloadsPanelMode = state.panelMode === 'list' ? 'list' : 'toast';
    return { active, entries, toastIds, panelMode, ready: true };
  });
  scheduleAutoHide();
}

/** Единый стор панели «Загрузки» (#1358). */
export const useDownloadsStore = create<DownloadsState>((set, get) => ({
  entries: [],
  ready: false,
  active: [],
  panelMode: 'closed',
  toastIds: [],
  hovered: false,
  frameHostMounted: false,

  toggleList: () => {
    clearAutoHide();
    const cur = get().panelMode;
    set({ panelMode: cur === 'list' ? 'closed' : 'list', toastIds: [] });
  },

  openList: () => {
    clearAutoHide();
    set({ panelMode: 'list', toastIds: [] });
  },

  close: () => {
    clearAutoHide();
    set({ panelMode: 'closed', toastIds: [], hovered: false });
  },

  setHovered: (hovered) => {
    set({ hovered });
    if (hovered) clearAutoHide();
    else scheduleAutoHide();
  },

  setFrameHostMounted: (frameHostMounted) => {
    set({ frameHostMounted });
  },

  clearHistory: async () => {
    // Оптимистичная очистка (I4) с откатом при отказе/недоступности команды моста
    // и проверкой поколения сессии, чтобы не восстановить записи чужого аккаунта (#1709).
    const gen = sessionGen;
    const previous = get().entries;
    set({ entries: [] });
    const cleared = await desktopDownloadsClear();
    if (!cleared && gen === sessionGen) {
      set((state) => ({
        entries: [
          ...state.entries,
          ...previous.filter((p) => !state.entries.some((e) => e.id === p.id)),
        ],
      }));
    }
  },

  reveal: (id) => desktopDownloadReveal(id),

  openFile: (id) => desktopDownloadOpen(id),
}));

/**
 * Идемпотентная инициализация подписок реестра загрузок: грузит стартовый
 * список `downloads_list` и вешает слушатели старта/прогресса/финиша.
 */
export function ensureDownloadsInitialized(): void {
  if (!isDesktopShell()) {
    if (!useDownloadsStore.getState().ready) {
      useDownloadsStore.setState({ ready: true });
    }
    return;
  }
  if (bridgeWired) return;
  bridgeWired = true;
  bridgeCleanups = [
    registerDownloadStartedListener(onDownloadStarted),
    registerDownloadProgressListener(onDownloadProgress),
    registerDownloadsListener(onDownloadFinished),
  ];
  const gen = sessionGen;
  void desktopDownloadsList().then((list) => {
    if (gen !== sessionGen) return;
    if (list) {
      useDownloadsStore.setState((state) => {
        // Не затираем живые события, успевшие прилететь до ответа downloads_list.
        const known = new Set(state.entries.map((e) => e.id));
        const merged = [...state.entries, ...list.filter((e) => !known.has(e.id))].slice(
          0,
          DOWNLOADS_REGISTRY_LIMIT,
        );
        return { entries: merged, ready: true };
      });
    } else {
      useDownloadsStore.setState({ ready: true });
    }
  });
}

/** Сброс пользовательского состояния загрузок при выходе или смене аккаунта (#1709). */
function resetDownloadsSession(): void {
  sessionGen += 1;
  clearAutoHide();
  bridgeCleanups.forEach((off) => off());
  bridgeCleanups = [];
  bridgeWired = false;
  useDownloadsStore.setState({
    entries: [],
    ready: false,
    active: [],
    panelMode: 'closed',
    toastIds: [],
    hovered: false,
  });
}

registerSessionReset(() => {
  resetDownloadsSession();
  // При выходе очищаем и реестр загрузок на диске оболочки (W15-09).
  void desktopDownloadsClear();
});

/** Сброс стора и таймеров (только для unit-тестов). */
export function resetDownloadsStoreForTests(): void {
  resetDownloadsSession();
  useDownloadsStore.setState({ frameHostMounted: false });
}
