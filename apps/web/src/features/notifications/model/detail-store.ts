import { create } from 'zustand';

/**
 * Единое состояние глобального Центра уведомлений (#1199):
 * - `centerOpen` — открыто ли среднее парящее окно Центра по центру экрана;
 * - `notificationId` — открытое уведомление во встроенном ридере (важное или
 *   безисточниковое — показывается внутри окна Центра со стрелкой «К списку»);
 * - `openedFromList` — пришёл ли пользователь в ридер из списка Центра (чтобы
 *   «Назад» / Esc возвращали к списку, а прямой вход из тоста сразу закрывал окно).
 */
interface NotificationDetailState {
  centerOpen: boolean;
  notificationId: string | null;
  openedFromList: boolean;
  openCenter: () => void;
  toggleCenter: () => void;
  closeCenter: () => void;
  /** Открыть встроенный ридер конкретного уведомления (из списка или тоста). */
  open: (id: string, fromList?: boolean) => void;
  /** Вернуться из ридера к списку Центра, не закрывая окно. */
  backToList: () => void;
  /** Закрыть ридер (если открыт из списка — вернуть список; иначе закрыть окно). */
  close: () => void;
  /** Полный сброс состояния при смене пользователя (AUD-005). */
  reset: () => void;
}

export const useNotificationDetailStore = create<NotificationDetailState>((set) => ({
  centerOpen: false,
  notificationId: null,
  openedFromList: false,
  openCenter: () => set({ centerOpen: true, notificationId: null, openedFromList: false }),
  toggleCenter: () =>
    set((s) =>
      s.centerOpen
        ? { centerOpen: false, notificationId: null, openedFromList: false }
        : { centerOpen: true, notificationId: null, openedFromList: false },
    ),
  closeCenter: () => set({ centerOpen: false, notificationId: null, openedFromList: false }),
  open: (id, fromList = false) =>
    set({ centerOpen: true, notificationId: id, openedFromList: fromList }),
  backToList: () => set({ notificationId: null, openedFromList: false }),
  close: () =>
    set((s) => ({
      notificationId: null,
      openedFromList: false,
      centerOpen: s.openedFromList ? s.centerOpen : false,
    })),
  reset: () => set({ centerOpen: false, notificationId: null, openedFromList: false }),
}));
