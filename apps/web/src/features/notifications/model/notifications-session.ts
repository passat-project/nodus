import { registerSessionReset } from '../../../shared/session-reset.js';
import { resetNotificationDeliveryPrefs } from '../../../shared/notifications/notification-delivery-prefs.js';
import { resetNotificationSoundSession } from '../../../shared/notifications/notification-sound.js';
import { useNotificationDetailStore } from './detail-store.js';
import { useNotificationsToastStore } from './toast-store.js';

let started = false;

/**
 * Уведомления в жизненном цикле сессии (AUD-005). Личные будила — тосты,
 * сводная «Требуют внимания» и открытая карточка уведомления — не переживают
 * смену пользователя: следующий вошедший в этой вкладке не должен видеть
 * превью чужих сообщений. Запуск — из оболочки, рядом с другими сессиями;
 * регистрация одна (повторный вызов — no-op).
 */
export function startNotificationsSession(): void {
  if (started) return;
  started = true;

  registerSessionReset(() => {
    useNotificationsToastStore.getState().resetSession();
    useNotificationDetailStore.getState().reset();
    resetNotificationDeliveryPrefs();
    resetNotificationSoundSession();
  });
}
