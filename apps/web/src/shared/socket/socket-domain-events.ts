import {
  ABSENCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS,
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  CUSTOM_FIELD_CATALOG_EVENTS,
  CUSTOM_FIELD_EVENTS,
  DICTIONARY_CATALOG_EVENTS,
  HOME_BROADCAST_EVENTS,
  PROJECT_AUDIENCE_EVENTS,
  PROJECT_CATALOG_EVENTS,
  REGISTRY_EVENTS,
  REPORT_AUDIENCE_EVENTS,
  RESOURCE_BROADCAST_EVENTS,
  TASK_EVENTS,
  WORKFLOW_CATALOG_EVENTS,
} from '@nodus/contracts';

/**
 * Полный список доменных событий, на которые подписывается WS-клиент портала (#104, #311).
 * Вынесен из `socket-client.ts` по правилу I5 (≤ 300 строк).
 */
export const DOMAIN_EVENTS = [
  'chat.message_sent',
  'chat.message_edited',
  'chat.message_deleted',
  'chat.message_read',
  'chat.message_pinned',
  'chat.message_unpinned',
  'chat.reaction_added',
  'chat.reaction_removed',
  CHAT_EVENTS.POLL_VOTE,
  CHAT_EVENTS.POLL_CLOSED,
  CHAT_EVENTS.POLL_EDITED,
  'chat.thread_created',
  'chat.conversation_created',
  'chat.conversation_updated',
  'chat.member_added',
  'chat.member_removed',
  'chat.member_role_changed',
  'chat.attachment_updated',
  'chat.favorite_added',
  'chat.favorite_removed',
  'chat.favorite_updated',
  'chat.link_preview_ready',
  'chat.attachment_preview_ready',
  CHAT_EVENTS.STICKER_PACK_CREATED,
  CHAT_EVENTS.STICKER_PACK_UPDATED,
  CHAT_EVENTS.STICKER_PACK_DELETED,
  CHAT_EVENTS.STICKER_ADDED,
  CHAT_EVENTS.STICKER_REMOVED,
  CHAT_EVENTS.STICKER_PACK_INSTALLED,
  CHAT_EVENTS.STICKER_PACK_UNINSTALLED,
  CHAT_EVENTS.VOICE_LISTENED,
  // Расшифровка голосового обновилась (#1241): комната беседы — кнопка текста
  // и расшифровка доезжают в пузырь без рефетча.
  CHAT_EVENTS.VOICE_TRANSCRIBED,
  // Сигнал живой активности в неконфиденциальной ветке проекта (#456).
  CHAT_EVENTS.PROJECT_ACTIVITY,
  // Синхронизация личных настроек беседы/проекта (muted/pinned/snoozed/hidden/following) между вкладками (#1511).
  CHAT_EVENTS.USER_STATE_CHANGED,
  // Обновление обратных ссылок сущностей (#1395): инвалидация кэша без F5.
  CHAT_EVENTS.BACKLINKS_CHANGED,
  // Очистка вложений администратором хранилища (#1238): лента и витрина чата
  // перечитываются без F5, чтобы показать заглушку вместо 404.
  CHAT_EVENTS.ATTACHMENTS_PURGED,
  'notification.dispatch_requested',
  'notification.read',
  ...Object.values(TASK_EVENTS),
  ...CUSTOM_FIELD_CATALOG_EVENTS,
  ...DICTIONARY_CATALOG_EVENTS,
  ...WORKFLOW_CATALOG_EVENTS,
  ...PROJECT_CATALOG_EVENTS,
  ...PROJECT_AUDIENCE_EVENTS,
  CUSTOM_FIELD_EVENTS.FORMULA_CHANGED,
  ...ABSENCE_BROADCAST_EVENTS,
  ...Object.values(CORRESPONDENCE_EVENTS),
  ...HOME_BROADCAST_EVENTS,
  ...REPORT_AUDIENCE_EVENTS,
  ...RESOURCE_BROADCAST_EVENTS,
  CALENDAR_EVENTS.EVENT_CHANGED,
  ...Object.values(REGISTRY_EVENTS),
] as const;
