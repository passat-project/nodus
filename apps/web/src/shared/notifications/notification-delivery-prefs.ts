import {
  chatMessageNotificationCategory,
  companyMinutesOfDay,
  DEFAULT_COMPANY_TIMEZONE,
  DEFAULT_NOTIFICATION_CATEGORIES,
  isNotificationCategoryPushEnabled,
  isNotificationPaused,
  type NotificationCategoriesSettings,
  type NotificationSettings,
} from '@nodus/contracts';

/** Клиентский снимок настроек доставки (DND, пауза фокуса, матрица категорий, #2021). */
export interface NotificationDeliveryPrefs {
  dndEnabled: boolean;
  dndStart: string;
  dndEnd: string;
  pauseUntil: string | null;
  categories: NotificationCategoriesSettings;
}

const DEFAULT_PREFS: NotificationDeliveryPrefs = {
  // Канонический дефолт БД и тост-стора (#1578): тихие часы включены до первого ответа `/notifications/settings`.
  dndEnabled: true,
  dndStart: '22:00',
  dndEnd: '08:00',
  pauseUntil: null,
  categories: DEFAULT_NOTIFICATION_CATEGORIES,
};

let currentPrefs: NotificationDeliveryPrefs = { ...DEFAULT_PREFS };

/** Обновляет клиентский снимок настроек доставки при загрузке/обновлении `/notifications/settings`. */
export function syncNotificationDeliveryPrefs(
  settings: Partial<NotificationSettings> | null | undefined,
): void {
  if (!settings) return;
  currentPrefs = {
    dndEnabled: settings.dndEnabled ?? currentPrefs.dndEnabled,
    dndStart: settings.dndStart ?? currentPrefs.dndStart,
    dndEnd: settings.dndEnd ?? currentPrefs.dndEnd,
    pauseUntil: settings.pauseUntil !== undefined ? settings.pauseUntil : currentPrefs.pauseUntil,
    categories: settings.categories ?? currentPrefs.categories,
  };
}

/** Сбрасывает клиентский снимок настроек доставки при выходе или смене аккаунта. */
export function resetNotificationDeliveryPrefs(): void {
  currentPrefs = { ...DEFAULT_PREFS };
}

/** Возвращает текущий снимок настроек доставки уведомлений. */
export function getNotificationDeliveryPrefs(): NotificationDeliveryPrefs {
  return currentPrefs;
}

/** Проверяет, попадает ли момент `now` в окно DND по часовому поясу компании. */
export function isDeliveryDndActive(
  prefs: Pick<NotificationDeliveryPrefs, 'dndEnabled' | 'dndStart' | 'dndEnd'> = currentPrefs,
  now: Date = new Date(),
  timeZone: string = DEFAULT_COMPANY_TIMEZONE,
): boolean {
  if (!prefs.dndEnabled) return false;
  const minutes = companyMinutesOfDay(now, timeZone);
  const [sh, sm] = prefs.dndStart.split(':').map(Number);
  const [eh, em] = prefs.dndEnd.split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(eh) || sh === undefined || eh === undefined) {
    return false;
  }
  const start = sh * 60 + (sm || 0);
  const end = eh * 60 + (em || 0);
  return start <= end ? minutes >= start && minutes < end : minutes >= start || minutes < end;
}

/**
 * Проверяет, нужно ли подавить живой десктоп-попап чата по DND, активной паузе
 * фокуса или выключенному пушу категории (#2021). Срочные (`urgent`) пробивают всё.
 */
export function shouldSuppressDesktopChatPopup(
  params: {
    conversationType?: string | null;
    urgent?: boolean;
    mentionedMe?: boolean;
    isReplyToMe?: boolean;
    threadRootId?: string | null;
    timeZone?: string;
  },
  now: Date = new Date(),
  prefs: NotificationDeliveryPrefs = currentPrefs,
): boolean {
  if (params.urgent) return false;
  if (isDeliveryDndActive(prefs, now, params.timeZone)) return true;
  if (isNotificationPaused(prefs.pauseUntil, now)) return true;
  const category = chatMessageNotificationCategory(params);
  return !isNotificationCategoryPushEnabled(prefs.categories, category);
}
