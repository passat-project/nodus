/** Реэкспорт чистого форматера 2-строчных карточек из shared-слоя для совместимости I6 (#1626). */
export {
  presentFeedNotification,
  presentNotification,
  type ChatNotificationSourceKind,
  type NotificationPresentation,
  type PresentableNotification,
} from '../../../shared/notifications/format-notification.js';
