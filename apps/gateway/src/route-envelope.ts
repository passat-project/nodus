import type { Server } from 'socket.io';
import {
  ABSENCE_AUDIENCE_EVENTS,
  ABSENCE_BROADCAST_EVENTS,
  CHAT_EVENTS,
  CUSTOM_FIELD_CATALOG_EVENTS,
  CUSTOM_FIELD_EVENTS,
  DICTIONARY_CATALOG_EVENTS,
  DIRECTORY_EVENTS,
  HOME_BROADCAST_EVENTS,
  NOTIFICATION_EVENTS,
  PROJECT_AUDIENCE_EVENTS,
  PROJECT_CATALOG_EVENTS,
  REPORT_AUDIENCE_EVENTS,
  VIEWS_BROADCAST_EVENTS,
  WORKFLOW_CATALOG_EVENTS,
  type RealtimeEnvelope,
} from '@nodus/contracts';

import type { MembershipStore } from './membership.ts';
import { routeNotificationDispatchBatch } from './route-notification-batch.ts';
import { routeCalendarEvent, routeResourceEvent } from './route-resource-event.ts';
import {
  emitToUserRooms as emitToUsers,
  routeTaskEvent,
  stripServiceAudience as withoutAudience,
} from './route-task-event.ts';
import { convRoom, PRESENCE_ROOM, revokeConvRoom, userRoom } from './rooms.ts';

/** Деактивация сотрудника (directory, payload `{ userId }`) — каталог contracts. */
export const USER_DEACTIVATED_EVENT = DIRECTORY_EVENTS.USER_DEACTIVATED;

/** Выпуск reset-ссылки: старые access-токены уже в стоп-листе API (#101) —
 *  открытые сокеты пользователя тоже рвём (клиент войдёт заново). */
export const USER_PASSWORD_RESET_ISSUED_EVENT = DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED;

/** Фактическая смена пароля: сокеты, открытые по старому паролю, не должны
 *  жить после ротации (легитимный клиент переподключится после входа). */
export const USER_PASSWORD_CHANGED_EVENT = DIRECTORY_EVENTS.USER_PASSWORD_CHANGED;

/** Массовый отзыв сессий (`logout-all` / смена пароля в профиле, SEC-06). */
export const USER_SESSIONS_REVOKED_EVENT = DIRECTORY_EVENTS.USER_SESSIONS_REVOKED;

/** Смена прав или состава роли (SEC-18): клиенты обязаны перепройти хендшейк со свежим JWT. */
export const ROLE_ACCESS_CHANGED_EVENT = DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED;

/** Установка/снятие пака «себе» (#318): меняется только набор владельца. */
const STICKER_INSTALL_EVENTS = new Set<string>([
  CHAT_EVENTS.STICKER_PACK_INSTALLED,
  CHAT_EVENTS.STICKER_PACK_UNINSTALLED,
]);

/** Каталожные события «Процессов» (#428, ADR-0024): без audience — рассылка
 *  всем аутентифицированным сокетам (паттерн корпоративных стикерпаков);
 *  клиенты инвалидируют типы, статусы и маршруты. Явный список, а не префикс
 *  `workflow.`: у ADR-0025 будут некаталожные workflow.* с адресацией. */
const WORKFLOW_CATALOG = new Set<string>(WORKFLOW_CATALOG_EVENTS);

/**
 * Каталог атрибутов и справочников (#431): определения и варианты списков
 * видят все — широковещательно в presence-комнату, как `workflow.*`.
 * Клиенты инвалидируют реестр атрибутов, блок «Атрибуты» карточек и
 * подписи вариантов во всех полях с этим списком.
 */
const CUSTOM_FIELD_CATALOG = new Set<string>([
  ...CUSTOM_FIELD_CATALOG_EVENTS,
  ...DICTIONARY_CATALOG_EVENTS,
]);

/** Каталог видов папок (#556, О6): справочные данные без персональных
 *  данных и без привязки к проекту — широковещательно в presence, как
 *  каталог атрибутов. События самих узлов проекта (`NODE_CREATED`/`UPDATED`/
 *  `MOVED`/`DELETED`) маршрутизируются адресно через `PROJECT_AUDIENCE_EVENTS` (#1454). */
const PROJECT_CATALOG = new Set<string>(PROJECT_CATALOG_EVENTS);

/** Отсутствия (#1097): значки «в отпуске / на больничном» видны по всему
 *  порталу — событие уходит всем. Payload — только `{ absenceId, userId }`
 *  (ни причины, ни комментария): подробности клиент перечитывает через API,
 *  где сервер применяет права зрителя. */
const ABSENCE_BROADCAST = new Set<string>(ABSENCE_BROADCAST_EVENTS);

/** Адресные события счётчиков отсутствий (#1485): строго в user-комнаты `audience`. */
const ABSENCE_AUDIENCE = new Set<string>(ABSENCE_AUDIENCE_EVENTS);

/** Главная (#1201): обновление корпоративной раскладки уходит всем клиентам
 *  в presence-комнату; payload несёт только `{ scope, scopeId, revision }`. */
const HOME_BROADCAST = new Set<string>(HOME_BROADCAST_EVENTS);

/** Общие фильтры и корпоративные дефолты (#1319): широковещательно в presence-комнату. */
const VIEWS_BROADCAST = new Set<string>(VIEWS_BROADCAST_EVENTS);

/** Адресные события проекта (#646): только участникам, не в общий presence —
 *  имя/шифр секретного проекта не должны утекать всем. */
const PROJECT_AUDIENCE = new Set<string>(PROJECT_AUDIENCE_EVENTS);

/** События модуля «Отчёты» (#1466): адресные (`audience`) или broadcast (`realtimeBroadcast: true`). */
const REPORT_EVENTS_SET = new Set<string>(REPORT_AUDIENCE_EVENTS);

/** События, меняющие список бесед (lastMessage/unread/название/аватар) → дублируем в user-комнаты участников. */
const LIST_EVENTS = new Set([
  'chat.message_sent',
  'chat.message_edited',
  'chat.message_deleted',
  // Правка вопроса опроса — превью списка бесед (#1121).
  'chat.poll_edited',
  // #186: название/аватар видны в списке у всех участников.
  'chat.conversation_updated',
  // #1395: обратные ссылки обновились — рассылаем в user-комнаты участников `conversationId`,
  // чтобы открытая карточка упомянутой сущности обновилась без F5 (не-участники лички не получают).
  'chat.backlinks_changed',
  // #1238: файл удалён/восстановлен администратором хранилища — открытая беседа и
  // избранное участников перечитываются без F5.
  CHAT_EVENTS.ATTACHMENTS_PURGED,
]);

/**
 * Маршрутизация envelope по комнатам (чистая функция для юнит-тестов):
 * - события беседы → `conv:{conversationId}` (только члены в комнате);
 * - message_sent/edited/deleted → плюс user-комнаты участников (список бесед);
 * - message_read → комната беседы (галочки автора) + user:{reader} (свои устройства);
 * - conversation_created/member_added → user-комнаты затронутых;
 * - notification.* (#100) → user-комната получателя (payload.userId или
 *   snapshot.userId); прочие типы — игнор (стрим несёт все доменные события,
 *   gateway расходует только адресованные ему);
 * - chat.sticker_* (#318) — беседы у них нет: установка/снятие → user-комната
 *   установившего; содержимое пака → корпоративный всем (комната presence =
 *   все аутентифицированные сокеты), личный — user-комнаты payload.audience;
 * - directory.user.deactivated → принудительное отключение всех сокетов
 *   пользователя (сокет аутентифицирован один раз на хендшейке и иначе
 *   пережил бы деактивацию; клиент на `io server disconnect` сам не
 *   переподключается, refresh-сессии уже отозвал auth);
 * - directory.user.password_reset_issued / password_changed (#101) → то же
 *   отключение: доступ должен пропасть сразу, а не через TTL access-токена;
 *   переподключиться старым токеном не даст стоп-лист хендшейка (`revoked.ts`).
 */
export async function routeEnvelope(
  io: Server,
  store: MembershipStore,
  incoming: RealtimeEnvelope,
): Promise<void> {
  // Адресация читается из исходного payload, клиенту уходит envelope без
  // служебного `audience` (#328, #318): список адресатов — для gateway.
  const payload = (incoming.payload ?? {}) as Record<string, unknown>;
  const envelope = withoutAudience(incoming, payload);

  if (
    envelope.type === USER_DEACTIVATED_EVENT ||
    envelope.type === USER_PASSWORD_RESET_ISSUED_EVENT ||
    envelope.type === USER_PASSWORD_CHANGED_EVENT ||
    envelope.type === USER_SESSIONS_REVOKED_EVENT
  ) {
    if (typeof payload.userId === 'string') {
      const room = userRoom(payload.userId);
      // При смене пароля с сохранением текущей сессии разрешаем клиенту
      // попытаться обновить токен: чужие сессии получат 401 и вылетят на логин,
      // текущая вкладка переподключится бесшовно (SEC-06).
      if (envelope.type === USER_SESSIONS_REVOKED_EVENT && payload.allowReauth === true) {
        io.to(room).emit('auth:reauth', { reason: 'password_changed' });
      }
      // close=true: DISCONNECT-пакет уходит до закрытия транспорта (engine.io
      // дожидается drain), клиент получает `io server disconnect` без автореконнекта.
      io.in(room).disconnectSockets(true);
    }
    return;
  }

  // SEC-18: смена прав роли отзывает access-токены в API и требует нового
  // WS-хендшейка со свежим токеном (старые комнаты сбрасываются).
  if (envelope.type === ROLE_ACCESS_CHANGED_EVENT) {
    const userIds = Array.isArray(payload.userIds)
      ? payload.userIds.filter((id): id is string => typeof id === 'string')
      : [];
    for (const userId of new Set(userIds)) {
      const room = userRoom(userId);
      io.to(room).emit('auth:reauth', { reason: 'role_access_changed' });
      io.in(room).disconnectSockets(true);
    }
    return;
  }

  if (envelope.type === NOTIFICATION_EVENTS.DISPATCH_BATCH) {
    // #1278/#1281: пакетный fan-out — разворот в штатные `notification.dispatch_requested`.
    routeNotificationDispatchBatch(io, envelope, payload, withoutAudience);
    return;
  }

  if (envelope.type.startsWith('notification.')) {
    const snapshot = payload.snapshot as Record<string, unknown> | undefined;
    const target =
      (typeof payload.userId === 'string' && payload.userId) ||
      (typeof snapshot?.userId === 'string' ? snapshot.userId : null);
    if (target) {
      io.to(userRoom(target)).emit(envelope.type, envelope);
    }
    return;
  }

  // Каталожные события «Процессов» (#428): схемы и типы видят все —
  // широковещательно в комнату presence (все аутентифицированные сокеты).
  if (
    WORKFLOW_CATALOG.has(envelope.type) ||
    CUSTOM_FIELD_CATALOG.has(envelope.type) ||
    PROJECT_CATALOG.has(envelope.type) ||
    ABSENCE_BROADCAST.has(envelope.type)
  ) {
    io.to(PRESENCE_ROOM).emit(envelope.type, envelope);
    return;
  }

  // Главная (#1201): в общий presence уходит строго корпоративный scope === 'home';
  // будущие scope 'project'/'report' не могут случайно утечь всем сотрудникам.
  if (HOME_BROADCAST.has(envelope.type)) {
    if (payload.scope === 'home') {
      io.to(PRESENCE_ROOM).emit(envelope.type, envelope);
    }
    return;
  }

  // Общие фильтры и «Применить для всех» (#1319): уведомляем всех онлайн-клиентов.
  if (VIEWS_BROADCAST.has(envelope.type)) {
    io.to(PRESENCE_ROOM).emit(envelope.type, envelope);
    return;
  }

  // Отчёты (#1466): сужаем payload до безопасных идентификаторов; общедоступные
  // шаблоны/отчёты уходят в presence при `realtimeBroadcast: true`, личные и
  // проектные — строго адресно по `audience` (нулевая утечка метаданных).
  if (REPORT_EVENTS_SET.has(envelope.type)) {
    const safePayload: Record<string, unknown> = {};
    if (typeof payload.reportId === 'string') safePayload.reportId = payload.reportId;
    if (typeof payload.folderId === 'string') safePayload.folderId = payload.folderId;
    if (typeof payload.section === 'string') safePayload.section = payload.section;
    if (typeof payload.revision === 'number') safePayload.revision = payload.revision;
    const safeEnvelope: RealtimeEnvelope = { ...envelope, payload: safePayload };
    if (payload.realtimeBroadcast === true) {
      // При широковещательной рассылке в presence обезличиваем envelope: убираем actorId (SEC #1466).
      const anonEnvelope: RealtimeEnvelope = { ...safeEnvelope };
      delete (anonEnvelope as Partial<RealtimeEnvelope>).actorId;
      io.to(PRESENCE_ROOM).emit(envelope.type, anonEnvelope);
    } else {
      emitToUsers(io, safeEnvelope, memberIdsOf(payload.audience));
    }
    return;
  }

  // Задачи (#37, #1452): адресаты + обезличенный сигнал родительской задаче.
  if (envelope.type.startsWith('task.')) {
    routeTaskEvent(io, envelope, payload, emitToUsers, memberIdsOf);
    return;
  }

  // Формула ячейки (#632, O4): адресно — аудитория хоста. Каталожный
  // broadcast раскрывал бы hostId конфиденциальных записей.
  if (envelope.type === CUSTOM_FIELD_EVENTS.FORMULA_CHANGED) {
    emitToUsers(io, envelope, memberIdsOf(payload.audience));
    return;
  }

  // Реестры (#636, CTR-05): каталожные изменения уходят в presence с минимальным
  // `{ registryId }`; события строк сужаются до `{ registryId }` (без утечки
  // секретных projectId/taskId/rowId) и уходят либо адресно (`audience`), либо
  // broadcast при `realtimeBroadcast: true` (для открытых реестров без секретного контекста).
  if (envelope.type.startsWith('registry.')) {
    const registryId = typeof payload.registryId === 'string' ? payload.registryId : null;
    if (!registryId) return;
    const safeEnvelope: RealtimeEnvelope = {
      ...envelope,
      payload: { registryId },
    };
    if (
      envelope.type === 'registry.created' ||
      envelope.type === 'registry.updated' ||
      envelope.type === 'registry.archived' ||
      payload.realtimeBroadcast === true
    ) {
      io.to(PRESENCE_ROOM).emit(envelope.type, safeEnvelope);
    } else {
      emitToUsers(io, safeEnvelope, memberIdsOf(payload.audience));
    }
    return;
  }

  // Ресурсы (#470): строгий whitelist payload без утечки hideDetails в presence.
  if (envelope.type.startsWith('resource.')) {
    routeResourceEvent(io, envelope, payload);
    return;
  }

  // Календарь встреч (#471 Р7): только `calendar.event_changed` (событие компании → presence, остальные → audience).
  if (envelope.type.startsWith('calendar.')) {
    routeCalendarEvent(io, envelope, payload);
    return;
  }

  // Проект (#646): адресаты — участники проекта (payload.audience), не все.
  if (PROJECT_AUDIENCE.has(envelope.type)) {
    emitToUsers(io, envelope, memberIdsOf(payload.audience));
    return;
  }

  // Счётчики заявок на отсутствия (#1485): строго по user-комнатам из `audience`.
  if (ABSENCE_AUDIENCE.has(envelope.type)) {
    emitToUsers(io, envelope, memberIdsOf(payload.audience));
    return;
  }

  // Корреспонденция (#465): клиентский обработчик использует только `letterId`
  // для инвалидации кэша; сужаем payload до `{ letterId }`, чтобы доменные поля
  // (`projectId`, `changes`, `replyToLetterId`) не утекали в `PRESENCE_ROOM`.
  if (envelope.type.startsWith('correspondence.')) {
    const isBroadcast = payload.realtimeBroadcast === true;
    // Признак `broadcast: true` помогает клиенту не устраивать шторм `GET /letters/counters`
    // у всех 170 сотрудников при регистрации обычного письма (PERF-13).
    const safeEnvelope: RealtimeEnvelope = {
      ...envelope,
      payload:
        typeof payload.letterId === 'string'
          ? isBroadcast
            ? { letterId: payload.letterId, broadcast: true }
            : { letterId: payload.letterId }
          : {},
    };
    if (isBroadcast) {
      io.to(PRESENCE_ROOM).emit(envelope.type, safeEnvelope);
    } else {
      emitToUsers(io, safeEnvelope, memberIdsOf(payload.audience));
    }
    return;
  }

  if (envelope.type.startsWith('chat.sticker_')) {
    routeStickerEvent(io, envelope, payload);
    return;
  }

  const conversationId = typeof payload.conversationId === 'string' ? payload.conversationId : null;

  if (envelope.type === CHAT_EVENTS.PROJECT_ACTIVITY) {
    // #456: адресное обновление вкладки «Проекты» и общей «Ленты» — только участникам проекта.
    emitToUsers(io, envelope, memberIdsOf(payload.audience));
    return;
  }
  if (envelope.type === 'chat.conversation_created') {
    emitToUsers(io, envelope, memberIdsOf(payload.memberIds));
    return;
  }
  if (envelope.type === 'chat.member_added') {
    if (conversationId) {
      store.invalidateConversation?.(conversationId);
      io.to(convRoom(conversationId)).emit(envelope.type, envelope);
    }
    emitToUsers(io, envelope, memberIdsOf(payload.userIds));
    return;
  }
  if (envelope.type === 'chat.member_removed') {
    // #186: исключённый (payload.userId) теряет беседу из списка — его
    // user-комната; остальные участники рефечат счётчик и панель в conv-комнате.
    if (conversationId) {
      store.invalidateConversation?.(conversationId);
      io.to(convRoom(conversationId)).emit(envelope.type, envelope);
    }
    if (typeof payload.userId === 'string') {
      io.to(userRoom(payload.userId)).emit(envelope.type, envelope);
      // Событие доставлено — выводим его сокеты из комнаты беседы (#252).
      if (conversationId) await revokeConvRoom(io, payload.userId, conversationId);
    }
    return;
  }
  if (envelope.type === 'chat.member_role_changed') {
    // #186: смена роли видна участникам беседы (панель участников).
    if (conversationId) {
      io.to(convRoom(conversationId)).emit(envelope.type, envelope);
    }
    if (typeof payload.userId === 'string') {
      io.to(userRoom(payload.userId)).emit(envelope.type, envelope);
    }
    return;
  }
  if (envelope.type === 'chat.message_read') {
    const readerRoom = typeof payload.userId === 'string' ? userRoom(payload.userId) : null;
    if (conversationId) {
      // #771: unreadCount — личный остаток читателя, другим участникам он не
      // нужен (галочки читают upToSeq); комнату читателя исключаем через except,
      // чтобы он получил событие ровно один раз — из user-комнаты с unreadCount.
      const sharedPayload = { ...payload };
      delete sharedPayload.unreadCount;
      delete sharedPayload.unread;
      const target = readerRoom
        ? io.to(convRoom(conversationId)).except(readerRoom)
        : io.to(convRoom(conversationId));
      target.emit(envelope.type, { ...envelope, payload: sharedPayload });
    }
    if (readerRoom) {
      io.to(readerRoom).emit(envelope.type, envelope);
    }
    return;
  }
  // Избранное (#171), прослушивание голосовых (#1172) и личные настройки
  // беседы/проекта (#1511): личное состояние — только user-комната владельца.
  if (
    envelope.type === 'chat.favorite_added' ||
    envelope.type === 'chat.favorite_removed' ||
    envelope.type === 'chat.favorite_updated' ||
    envelope.type === 'chat.voice_listened' ||
    envelope.type === CHAT_EVENTS.USER_STATE_CHANGED
  ) {
    if (typeof payload.userId === 'string') {
      io.to(userRoom(payload.userId)).emit(envelope.type, envelope);
    }
    return;
  }
  if (!conversationId) {
    return; // message_*/reaction/pin/thread_created без беседы — некуда маршрутизировать
  }
  const cRoom = convRoom(conversationId);
  io.to(cRoom).emit(envelope.type, envelope);
  if (LIST_EVENTS.has(envelope.type)) {
    // PERF-14 + #1431: исключаем `conv:<id>` и шлём одним батчевым io.to(rooms)
    // вместо N отдельных сериализаций пакета на каждого участника.
    const rooms = [...new Set(await store.memberIds(conversationId))].map(userRoom);
    if (rooms.length > 0) {
      const target = io.to(rooms.length === 1 ? rooms[0]! : rooms);
      const emitter = typeof target.except === 'function' ? target.except(cRoom) : target;
      emitter.emit(envelope.type, envelope);
    }
  }
}

function routeStickerEvent(
  io: Server,
  envelope: RealtimeEnvelope,
  payload: Record<string, unknown>,
): void {
  if (STICKER_INSTALL_EVENTS.has(envelope.type)) {
    if (typeof payload.userId === 'string') {
      io.to(userRoom(payload.userId)).emit(envelope.type, envelope);
    }
    return;
  }
  if (payload.scope === 'corporate') {
    io.to(PRESENCE_ROOM).emit(envelope.type, envelope);
    return;
  }
  // Личный пак: только видящие его; без scope/audience (старый формат) — никому.
  emitToUsers(io, envelope, memberIdsOf(payload.audience));
}

function memberIdsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}
