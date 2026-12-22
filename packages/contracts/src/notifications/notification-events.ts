import { z } from 'zod';

import {
  notificationKindSchema,
  notificationPrioritySchema,
  notificationSourceSchema,
} from './notifications.schemas.js';

/**
 * Каталог доменных событий модуля notifications (I9). Payload клиентски
 * видим: тосты рисуются из snapshot без рефеча, список — рефеч (сервер —
 * истина). `notification.acked` удалена вместе с ack-механикой (ревизия
 * модели «важного» 05.10: подтверждение выпилено, повторы гасит прочтение).
 */
export const NOTIFICATION_EVENTS = {
  /** Единая точка входа диспетчера каналов: одиночное уведомление или повтор срочного. */
  DISPATCH_REQUESTED: 'notification.dispatch_requested',
  /**
   * Пакетная доставка первичных уведомлений (#1278, #1281): предотвращает 1:N раздувание
   * outbox `events` в групповых чатах. WS-gateway разворачивает компактный `{ shared, recipients }`
   * (и legacy `{ items }`) в штатные клиентские `notification.dispatch_requested` по комнатам `user:{userId}`.
   */
  DISPATCH_BATCH: 'notification.dispatch_batch',
  /** Прочтение/гашение (вход в источник, прочтение одного, авто-архивация фона). */
  READ: 'notification.read',
} as const;

/** Максимум получателей в одном пакетном событии `notification.dispatch_batch` (#1278). */
export const NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS = 200;

/** Снимок для тоста/бейджа: минимум полей, полный список — рефеч журнала. */
export const notificationSnapshotSchema = z.object({
  notificationId: z.uuid(),
  userId: z.uuid(),
  priority: notificationPrioritySchema,
  kind: notificationKindSchema,
  sourceId: z.uuid(),
  /** Тип источника (#252): тост задачи открывает карточку задачи; без поля —
   *  прежние эмиттеры чата (источник — беседа). */
  sourceType: notificationSourceSchema.optional(),
  conversationId: z.uuid().nullable(),
  conversationTitle: z.string().nullable(),
  messageId: z.uuid().nullable(),
  threadRootId: z.uuid().nullable(),
  /** Короткое превью текста или причина события (#1626); null — без текста. */
  preview: z.string().nullable(),
  /** Заголовок объекта-источника для 2-строчных карточек (#1626). */
  subjectTitle: z.string().nullable().optional(),
  /** seq сообщения-источника (#771): гашение попапа/тоста по watermark
   *  прочтения с другого устройства; нет у не-чатовых видов. */
  messageSeq: z.number().int().min(0).optional(),
  /** Момент правки источника (#771): событие о правке несёт её время, и
   *  клиентский read-гейт не должен глушить «прочитал до правки». */
  sourceUpdatedAt: z.iso.datetime().optional(),
  /** Имя актора для тоста (null — системное/повтор без имени). */
  actorName: z.string().nullable(),
  /** Идентификатор и подписанный URL аватара актора для живого тоста (#1626). */
  actorId: z.uuid().nullable().optional(),
  actorAvatarUrl: z.string().nullable().optional(),
  /** #1142: тихая доставка — окно «Не беспокоить». Клиент обновляет журнал
   *  и бейдж, но не показывает тост/попап; сервер остаётся источником тишины. */
  silent: z.boolean().optional(),
  /** Скрыть содержимое во всплывающих уведомлениях (ADR-0064: конфиденциальные письма/задачи, секретные проекты). */
  masked: z.boolean().optional(),
});
export type NotificationSnapshot = z.infer<typeof notificationSnapshotSchema>;

/**
 * Уведомление готово к доставке (создание или повтор срочного): gateway
 * маршрутизирует в комнату `user:{userId}`; attempt > 0 — повтор срочного
 * (тост повторного напоминания, C2).
 */
export const notificationDispatchPayloadSchema = z.object({
  snapshot: notificationSnapshotSchema,
  /** 0 — первая доставка; 1..N — повторы срочного. */
  attempt: z.number().int().min(0),
  /** seq строки журнала (курсор дельты клиента). */
  seq: z.number().int().positive(),
});
export type NotificationDispatchPayload = z.infer<typeof notificationDispatchPayloadSchema>;

/** Общие поля источника/сообщения для компактного пакета `notification.dispatch_batch` (#1281). */
export const notificationBatchSharedSnapshotSchema = z.object({
  sourceId: z.uuid(),
  sourceType: notificationSourceSchema.optional(),
  conversationId: z.uuid().nullable(),
  conversationTitle: z.string().nullable(),
  messageId: z.uuid().nullable(),
  threadRootId: z.uuid().nullable(),
  /** Короткое превью текста или причина события (#1626). */
  preview: z.string().nullable(),
  /** Заголовок объекта-источника для пачки (#1626). */
  subjectTitle: z.string().nullable().optional(),
  /** seq сообщения-источника (#771), общий для однородной пачки. */
  messageSeq: z.number().int().min(0).optional(),
  /** Момент правки источника (#771), общий для пачки. */
  sourceUpdatedAt: z.iso.datetime().optional(),
  actorName: z.string().nullable(),
  /** Идентификатор и подписанный URL аватара актора для пачки (#1626). */
  actorId: z.uuid().nullable().optional(),
  actorAvatarUrl: z.string().nullable().optional(),
  /** Скрыть содержимое во всплывающих уведомлениях для всей пачки (ADR-0064). */
  masked: z.boolean().optional(),
});
export type NotificationBatchSharedSnapshot = z.infer<typeof notificationBatchSharedSnapshotSchema>;

/** Индивидуальные поля получателя в компактном пакете `notification.dispatch_batch` (#1281). */
export const notificationBatchRecipientSchema = z.object({
  notificationId: z.uuid(),
  userId: z.uuid(),
  priority: notificationPrioritySchema,
  kind: notificationKindSchema,
  /** seq строки журнала (курсор дельты клиента). */
  seq: z.number().int().positive(),
  /** Номер попытки доставки (по умолчанию 0). */
  attempt: z.number().int().min(0).optional(),
  /** Тихая доставка в окне «Не беспокоить» (опускается при false). */
  silent: z.boolean().optional(),
});
export type NotificationBatchRecipient = z.infer<typeof notificationBatchRecipientSchema>;

/** Компактный формат пакета первичных уведомлений: общие поля вынесены в `shared` (#1281). */
export const notificationDispatchBatchCompactSchema = z.object({
  shared: notificationBatchSharedSnapshotSchema,
  recipients: z
    .array(notificationBatchRecipientSchema)
    .min(1)
    .max(NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS),
});
export type NotificationDispatchBatchCompactPayload = z.infer<
  typeof notificationDispatchBatchCompactSchema
>;

/**
 * Пакет первичных уведомлений (#1278, #1281): одна строка в outbox `events` и Redis Stream
 * на пачку до `NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS` получателей; `gateway`
 * разворачивает каждый элемент в одиночный `notification.dispatch_requested`.
 * Поддерживает компактный формат (`shared` + `recipients`) и legacy (`items`) для плавного обновления.
 */
export const notificationDispatchBatchPayloadSchema = z.union([
  notificationDispatchBatchCompactSchema,
  z.object({
    items: z
      .array(notificationDispatchPayloadSchema)
      .min(1)
      .max(NOTIFICATION_DISPATCH_BATCH_MAX_ITEMS),
  }),
]);
export type NotificationDispatchBatchPayload = z.infer<
  typeof notificationDispatchBatchPayloadSchema
>;

/** Гашение уведомлений пользователя (свои устройства: вкладки синхронны, D2). */
export const notificationReadPayloadSchema = z.object({
  userId: z.uuid(),
  /** Гашение по источнику (вход в чат/сущность) — id источника; по id — точечное прочтение. */
  sourceId: z.uuid().nullable(),
  /** Тип источника при гашении по сущности (#1624): позволяет клиенту отличать
   *  частичное чтение беседы (`conversation`, где гашение попапов идёт по `upToSeq`)
   *  от полного гашения карточки письма/задачи/проекта. */
  sourceType: notificationSourceSchema.optional(),
  notificationIds: z.array(z.uuid()).nullable(),
  readAt: z.iso.datetime(),
});
export type NotificationReadPayload = z.infer<typeof notificationReadPayloadSchema>;
