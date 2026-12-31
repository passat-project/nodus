import { z } from 'zod';

import { unreadBucketsSchema } from '../chat/unread-buckets.schemas.js';
import { userRefSchema } from '../directory/user-ref.schema.js';
import { cursorQuerySchema } from '../pagination/paginated.schema.js';
import {
  DEFAULT_NOTIFICATION_CATEGORIES,
  notificationCategoriesPatchSchema,
  notificationCategoriesSettingsSchema,
} from './notification-categories.js';

export * from './notification-categories.js';

/**
 * Контракты модуля notifications (#100, ADR-0016; приоритеты — #189/ADR-0017):
 * журнал уведомлений — источник истины; абстрактные приоритеты
 * urgent/high/medium/low, маппинг kind → priority — декларативная таблица
 * на бэке; ознакомление (ack) только для срочных. Русские строки UI — по
 * `kind` из i18n (I15), сервер лингвистики не несёт.
 */

/** Приоритет уведомления: абстрактная шкала важности, независимая от смысла
 *  события (ось kind); иерархия блоков Главной = иерархия приоритетов. */
export const notificationPrioritySchema = z.enum(['urgent', 'high', 'medium', 'low']);
export type NotificationPriority = z.infer<typeof notificationPrioritySchema>;

/**
 * Тип источника уведомления. kind — механика «что случилось» (заголовок
 * строки из i18n), sourceType/sourceId — «где» (переход по клику).
 * `urgent.message`/`chat.*` — живые источники; `action.*` — заделы под
 * поручения/согласования (бэк-источники появятся с модулями).
 */
export const notificationKindSchema = z.enum([
  'urgent.message',
  'chat.direct_message',
  'chat.group_message',
  /** Сообщение в чате задачи (`conversation.type === 'task'`, #2021). */
  'chat.task_message',
  /** Сообщение в чате письма (`conversation.type === 'letter'`, #2021). */
  'chat.letter_message',
  'chat.mention',
  'chat.thread_reply',
  'chat.channel_post',
  'chat.message_edited',
  /** Реакция другого сотрудника на моё сообщение в чате или треде (#1845). */
  'chat.reaction',
  'action.assignment',
  'action.approval',
  'action.deadline',
  /** Задача ждёт решения решающего (#433): держатель шага вне задачи. */
  'action.decision',
  /** Нужно сдать свою отметку сбора (#434): адресные раунды; для «Все
   *  сотрудники» персональные уведомления не рассылаются. */
  'action.press',
  /** Результат отметки возвращён на доработку (#434). */
  'task.press_returned',
  'task.press_blocked',
  /** Задача выполнена без утверждения (из работы сразу в «Итог») —
   *  постановщику (#37). */
  'task.completed',
  /** Задача возвращена в работу — ответственному (#37). */
  'task.returned',
  /** Задача вошла в этап «Утверждение» — постановщику (#378). */
  'task.awaiting_approval',
  /** Задача отменена (итог «отменена») — исполнителю и соисполнителям (#378). */
  'task.cancelled',
  /** Задача удалена постановщиком — ответственному и соисполнителям (#1545). */
  'task.deleted',
  /** Работа отклонена утверждающим (итог «отклонена») — автору и
   *  исполнителю (#430, ADR-0025 п.1). */
  'task.rejected',
  /** Работа принята: «Утверждение» → «Итог» с исходом «выполнена» —
   *  исполнителю (ADR-0020, дополнение 2). */
  'task.approved',
  /** Срок задачи фактически изменён (поставлен/перенесён/снят) —
   *  постановщику, ответственному и соисполнителям (#996). */
  'task.deadline_changed',
  /** Напоминание о скором сроке задачи (за 1 рабочий день, #1676) —
   *  исполнителю и соисполнителям; в колокольчик и чат задачи, БЕЗ Web Push
   *  на телефон (телефон — помощник для мессенджера, не замена десктопу). */
  'task.deadline_soon',
  /** Сотрудника вручную добавили наблюдателем в задачу (#440). */
  'task.observer_added',
  /** Сотрудника вручную добавили наблюдателем в письмо (#440). */
  'letter.observer_added',
  /** Письмо принято из общего ящика — держателям `correspondence.register`
   *  (#56, В4: Вике нужно реагировать быстро). */
  'letter.arrived',
  /** Общий ящик не читается после нескольких неудачных попыток (#56, В4). */
  'mail.sync_failed',
  /** Исходящее письмо не отправлено (#56, Р7 → #464). */
  'letter.send_failed',
  /** Шаг «Уведомить» кнопки или правила (#634): системное сообщение по
   *  записи (задача/письмо) — текст шага, источник — сама запись. */
  'step_notice',
  /** Правило отключилось само после серии сбоев (#448): владельцу правила —
   *  проверьте журнал и включите снова. Источник — маршрут (`workflow`). */
  'rule_disabled',
  /** Задача перешла на стадию, где ждут действия по роли сотрудника (#1416). */
  'task.stage_action',
  /** Проект перешёл на стадию, ожидающую ручной кнопки руководства (#1416). */
  'project.action_required',
  /** Стадия проекта сменилась автоматически по схеме (#1416, низкий приоритет). */
  'project.stage_changed',
  /** Уведомление администратора о большом объёме вложений сотрудника (#1238). */
  'file.storage_notice',
  /** Новое/изменённое/отменённое бронирование для ответственного ресурса или водителя (#470). */
  'resource.booking_assigned_owner',
  /** Запрос на подтверждение бронирования, требующего согласования (#470). */
  'resource.booking_approval_requested',
  /** Решение по заявке на бронирование (подтверждено или отклонено; #470). */
  'resource.booking_decision',
  /** Бронирование отменено другим сотрудником или администратором (#470). */
  'resource.booking_cancelled_by_other',
  'resource.booking_return_due',
  'calendar.invited',
  'calendar.event_updated',
  'calendar.event_cancelled',
  'calendar.rsvp_changed',
  'calendar.reminder',
  'calendar.resource_detached',
  /** Новая заявка на отсутствие в пределах окна напоминания (#1485). */
  'absence.requested',
  /** Срочная заявка на отсутствие в пределах красного порога (#1485). */
  'absence.requested_urgent',
  /** Заявка на отсутствие одобрена кадровиком (#1485). */
  'absence.approved',
  /** Заявка на отсутствие отклонена кадровиком с причиной (#1485). */
  'absence.rejected',
  /** Напоминание кадровику о приближении планового отсутствия (#1485). */
  'absence.reminder_hr',
  /** Срочное напоминание кадровику о наступлении красного порога (#1485). */
  'absence.reminder_urgent',
  /** Напоминание сотруднику о приближении его планового отсутствия (#1485). */
  'absence.reminder_employee',
]);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/**
 * Типы уведомлений, которые НИКОГДА не отправляются в Web Push на телефон:
 * - `chat.message_edited` (#1624): осознанная правка не будит телефон;
 * - `task.deadline_soon` (#1676): телефон используется как помощник для
 *   оперативного мессенджера, а не замена десктоп-приложению — заранее о сроке
 *   задачи предупреждаем спокойно в колокольчике и чате задачи без пуша на телефон.
 *
 * Единая точка правды для `DispatchHandler`, `DispatchBatchWebPushHandler`,
 * `WebPushWorker` и `WebPushService`.
 */
export const WEB_PUSH_EXCLUDED_KINDS: ReadonlySet<string> = new Set<NotificationKind>([
  'chat.message_edited',
  'task.deadline_soon',
]);

/** Проверяет, запрещён ли тип уведомления для отправки через Web Push на телефон. */
export function isWebPushExcludedKind(kind: string | null | undefined): boolean {
  return typeof kind === 'string' && WEB_PUSH_EXCLUDED_KINDS.has(kind);
}

export const notificationSourceSchema = z.enum([
  'conversation',
  'message',
  'task',
  'letter',
  'project',
  'workflow',
  /** Ящик приёма почты (#56): клика нет — источник «почта молчит». */
  'mail',
  /** Хранилище файлов (#1238): клика нет — информационное уведомление об объёме. */
  'storage',
  /** Бронирование ресурса (#470): клик открывает слайдер `CardKind = 'booking'`. */
  'resource_booking',
  'calendar_event',
  /** Заявка на отсутствие (#1485): клик открывает `/company?view=absences&requests=...`. */
  'absence',
]);
export type NotificationSource = z.infer<typeof notificationSourceSchema>;

/** Прочитать все уведомления сущности (открыта карточка или быстрая галочка на группе Центра, #252, #856, #1710, #2021). */
export const readNotificationsBySourceBodySchema = z.object({
  sourceType: z.enum([
    'conversation',
    'task',
    'letter',
    'project',
    'resource_booking',
    'calendar_event',
    'absence',
    'workflow',
    'mail',
    'storage',
  ]),
  sourceId: z.uuid(),
});
export type ReadNotificationsBySourceBody = z.infer<typeof readNotificationsBySourceBodySchema>;

/** Строка журнала уведомлений (единая выдача ленты Главной, колокольчика и дельты). */
export const notificationSchema = z.object({
  id: z.uuid(),
  /** Глобальный порядок журнала (bigserial): курсор дельты после reconnect. */
  seq: z.number().int().positive(),
  priority: notificationPrioritySchema,
  kind: notificationKindSchema,
  sourceType: notificationSourceSchema,
  sourceId: z.uuid(),
  /** Правило процесса для sourceType=workflow (#1110): переход к правилу. */
  ruleId: z.uuid().nullable().optional(),
  /** Кто породил (автор сообщения); null — системное. */
  actor: userRefSchema.nullable(),
  /** Превью текста или причина события (#1626); null — без текста. */
  preview: z.string().nullable(),
  /** Заголовок объекта-источника для 2-строчных карточек (задача, письмо, встреча, проект; #1626). */
  subjectTitle: z.string().nullable().optional(),
  /** Полный текст важного — тело «листа ознакомления» (только urgent). */
  urgentText: z.string().nullable(),
  conversationId: z.uuid().nullable(),
  /** Название беседы («где»); у direct — null, строка покажет автора. */
  conversationTitle: z.string().nullable(),
  messageId: z.uuid().nullable(),
  threadRootId: z.uuid().nullable(),
  createdAt: z.iso.datetime(),
  readAt: z.iso.datetime().nullable(),
  /** Ознакомление (СЭД-паттерн): только urgent, отдельный от readAt акт. */
  ackAt: z.iso.datetime().nullable(),
});
export type Notification = z.infer<typeof notificationSchema>;

/** Сводка для индикации «число + точка» (колокольчик, рейка, document.title)
 *  и точных счётчиков системных вкладок Центра уведомлений (#1967). */
export const notificationSummarySchema = z.object({
  /** Непрочитанные важные (urgent+high+medium) — ЧИСЛО. */
  attention: z.number().int().min(0),
  urgent: z.number().int().min(0),
  high: z.number().int().min(0),
  medium: z.number().int().min(0),
  /** Непрочитанный низкий — ТОЧКА без числа (cap отображения «999+» — клиент). */
  low: z.number().int().min(0),
  /** Непрочитанные упоминания (`kind = 'chat.mention'`, #1967). */
  mentions: z.number().int().min(0).optional(),
  /** Непрочитанные уведомления категории «Задачи» с учётом фильтра колокольчика (#2021). */
  tasks: z.number().int().min(0).optional(),
  /** Непрочитанные сообщения чатов задач (`kind = 'chat.task_message'`, #2021). */
  taskChats: z.number().int().min(0).optional(),
  /** Сводка непрочитанных по 4 уровням для значка панели задач, трея и вкладки
   *  с учётом столбца «Панель задач» матрицы категорий (#2081). */
  taskbar: unreadBucketsSchema.optional(),
});
export type NotificationSummary = z.infer<typeof notificationSummarySchema>;

/** Фильтры ленты: пилюли Главной + низкий + «Все» (история журнала). */
export const notificationFilterSchema = z.enum(['attention', 'unread', 'mentions', 'low', 'all']);
export type NotificationFilter = z.infer<typeof notificationFilterSchema>;

export const listNotificationsQuerySchema = cursorQuerySchema.extend({
  filter: notificationFilterSchema.default('attention'),
  /** Подстрока по превью (поиск Главной). */
  q: z.string().trim().max(200).optional(),
  /** Дельта после reconnect: только записи журнала с seq > afterSeq (query-строка → число, W16-32). */
  afterSeq: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;

/** Ответ списка — канон `{ items, nextCursor }` (I7). */
export const notificationPageSchema = z.object({
  items: z.array(notificationSchema),
  nextCursor: z.string().nullable(),
  /** Курсор дельты (max seq страницы) — клиент хранит для afterSeq. */
  lastSeq: z.number().int().nonnegative(),
});
export type NotificationPage = z.infer<typeof notificationPageSchema>;

/** Политика дневного лимита важных (#177): счётчик зарядов молнии.
 *  Сутки скользящие (не календарные): resetAt = старейшая отправка отправителя
 *  за последние 24ч + 24ч; null — лимит не исчерпан, ожидания нет. */
export const urgentPolicySchema = z.object({
  remaining: z.number().int().min(0),
  limit: z.number().int().min(0),
  resetAt: z.iso.datetime().nullable(),
  /** Потолок участников для важных. */
  groupMax: z.number().int().min(0),
});
export type UrgentPolicy = z.infer<typeof urgentPolicySchema>;

/** Доступные встроенные мелодии уведомлений (#2017). */
export const notificationSoundPresetSchema = z.enum(['nodus', 'knock', 'bamboo', 'glass']);
export type NotificationSoundPreset = z.infer<typeof notificationSoundPresetSchema>;

/** Область действия серверного переопределения звука (#2017): только срочные или все. */
export const notificationCustomSoundScopeSchema = z.enum(['urgent', 'all']);
export type NotificationCustomSoundScope = z.infer<typeof notificationCustomSoundScopeSchema>;

/** Read-only метаданные серверного переопределения звука (отдаются только пользователям allowlist). */
export const notificationCustomSoundSchema = z.object({
  scope: notificationCustomSoundScopeSchema,
  /** Громкость воспроизведения 0.1..1.0. */
  volume: z.number().min(0.1).max(1),
  /** Короткий хэш содержимого аудиофайла для кэширования на клиенте. */
  version: z.string().min(1).max(64),
});
export type NotificationCustomSound = z.infer<typeof notificationCustomSoundSchema>;

const timeHhMmSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'time hh:mm');

/** Настройки уведомлений пользователя (DND-расписание, режим фокуса, категории и звук, #2017, #2021). */
export const notificationSettingsSchema = z.object({
  dndEnabled: z.boolean(),
  /** Начало/конец окна «не беспокоить», локальное «ЧЧ:ММ» по 24-часовой
   *  сетке (99:99 — не время). */
  dndStart: timeHhMmSchema,
  dndEnd: timeHhMmSchema,
  /** Временный режим концентрации («Пауза» до указанного момента UTC ISO; null — не активна, #2021). */
  pauseUntil: z.iso.datetime().nullable().default(null),
  /** Персональные настройки 7 настраиваемых категорий (колокольчик × пуши × панель задач; `urgent` всегда вкл., #2021, #2081). */
  categories: notificationCategoriesSettingsSchema.default(DEFAULT_NOTIFICATION_CATEGORIES),
  /** Включён ли звук всплывающих уведомлений (по умолчанию true). */
  soundEnabled: z.boolean().default(true),
  /** Выбранная встроенная мелодия обычных уведомлений (по умолчанию 'nodus'). */
  soundPreset: notificationSoundPresetSchema.default('nodus'),
  /** Серверное переопределение звука (только чтение; null вне allowlist/окна). */
  customSound: notificationCustomSoundSchema.nullable().optional(),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

/** Частичный патч настроек: без `.default()`, чтобы неуказанные поля не затирались. */
export const updateNotificationSettingsBodySchema = z
  .object({
    dndEnabled: z.boolean().optional(),
    dndStart: timeHhMmSchema.optional(),
    dndEnd: timeHhMmSchema.optional(),
    pauseUntil: z.iso.datetime().nullable().optional(),
    categories: notificationCategoriesPatchSchema.optional(),
    soundEnabled: z.boolean().optional(),
    soundPreset: notificationSoundPresetSchema.optional(),
  })
  .refine((v) => Object.values(v).some((value) => value !== undefined), {
    message: 'at least one field required',
  });
export type UpdateNotificationSettingsBody = z.infer<typeof updateNotificationSettingsBodySchema>;

/** Запись журнала доставок одного уведомления (D6: когда и каким каналом). */
export const notificationDeliverySchema = z.object({
  channel: z.enum(['ws', 'repeat', 'push']),
  /** Попытка повтора (channel='repeat': 1..N); ws/push — 0. */
  attempt: z.number().int().min(0),
  deliveredAt: z.iso.datetime(),
});
export type NotificationDelivery = z.infer<typeof notificationDeliverySchema>;

/** Публичная конфигурация Web Push (#1283): клиент запрашивает VAPID-ключ перед подпиской. */
export const pushVapidConfigSchema = z.object({
  enabled: z.boolean(),
  publicKey: z.string().min(32).nullable(),
});
export type PushVapidConfig = z.infer<typeof pushVapidConfigSchema>;

/** Декодирует base64url в байты (работает и в Node.js, и в браузере без Buffer). */
function decodeBase64UrlBytes(raw: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(raw)) return null;
  const base64 = raw.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  try {
    const binary = globalThis.atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

/** Ключи шифрования браузерной подписки Web Push (RFC 8291, base64url):
 *  - `p256dh`: ровно 65 байт несжатой точки P-256 (префикс 0x04);
 *  - `auth`: ровно 16 байт секрета аутентификации. */
export const pushSubscriptionKeysSchema = z.object({
  p256dh: z
    .string()
    .trim()
    .refine((value) => {
      const bytes = decodeBase64UrlBytes(value);
      return bytes !== null && bytes.length === 65 && bytes[0] === 0x04;
    }, 'Ожидается ключ P-256 (65 байт в base64url, префикс 0x04)'),
  auth: z
    .string()
    .trim()
    .refine((value) => {
      const bytes = decodeBase64UrlBytes(value);
      return bytes !== null && bytes.length === 16;
    }, 'Ожидается секрет auth (16 байт в base64url)'),
});
export type PushSubscriptionKeys = z.infer<typeof pushSubscriptionKeysSchema>;

/** Регистрация или обновление подписки устройства на Web Push (#1283). */
export const upsertPushSubscriptionBodySchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
  keys: pushSubscriptionKeysSchema,
  userAgent: z.string().trim().max(200).optional(),
});
export type UpsertPushSubscriptionBody = z.infer<typeof upsertPushSubscriptionBodySchema>;

/** Удаление подписки устройства (отключение в настройках или при выходе из аккаунта). */
export const deletePushSubscriptionBodySchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2048),
});
export type DeletePushSubscriptionBody = z.infer<typeof deletePushSubscriptionBodySchema>;

/** Безопасная карточка подключённого устройства без секретных ключей и полного endpoint. */
export const pushSubscriptionSummarySchema = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PushSubscriptionSummary = z.infer<typeof pushSubscriptionSummarySchema>;
