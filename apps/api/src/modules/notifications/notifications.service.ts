import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  ListNotificationsQuery,
  Notification,
  NotificationDelivery,
  NotificationPage,
  NotificationSettings,
  NotificationSummary,
  UpdateNotificationSettingsBody,
  UserRef,
} from '@nodus/contracts';
import { NOTIFICATION_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { listNotificationsWithLayout } from './notifications-list.helper.js';
import {
  TransactionRunner,
  type TransactionClient,
} from '../../core/database/transaction-runner.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import {
  CHAT_MEMBERSHIP_READER,
  type ChatConversationState,
  type ChatMembershipReader,
} from '../chat/membership-reader.port.js';
import {
  buildInsertsFromEditedEvent,
  buildInsertsFromMessageEvent,
  type MessageEditedInsertEvent,
  type MessageSentInsertEvent,
} from './notification-builders.js';
import { NotificationsAccessRepository } from './notifications-access.repository.js';
import {
  NotificationsRepository,
  parseNotificationSeqBigInt,
  type NotificationInsert,
} from './notifications.repository.js';
import { CustomSoundService } from './custom-sound.service.js';
import { isDndActive } from './dnd.js';
import { DEFAULT_NOTIFICATION_SETTINGS } from './notification-settings.repository.js';
import { WEB_PUSH_TTL_SECONDS } from './web-push.constants.js';
import { WebPushPrivacyService } from './web-push-privacy.service.js';

/** Подписанный аватар в Web Push живёт столько же, сколько push на провайдере
 *  (24 ч): иначе телефон, пробывший офлайн дольше TTL, покажет уведомление с
 *  истёкшей иконкой. Аватар неконфиденциален, подпись ограничена одним файлом,
 *  ответ `/files/:id/content` — `private` (#1325). */
const PUSH_AVATAR_URL_TTL_SECONDS = WEB_PUSH_TTL_SECONDS;

/** Кэш настроек для гейта доставки: одно чтение на пачку уведомлений. */
const SETTINGS_TTL_MS = 30_000;
const SETTINGS_CACHE_MAX = 1_000;

/**
 * Бизнес-логика журнала уведомлений (ADR-0016): лента/сводка, ознакомление,
 * «ознакомились N из M», настройки, гашение по источнику. Создание строк —
 * events/message-sent.handler (конвейер событий); HTTP сервис не знает.
 */
@Injectable()
export class NotificationsService {
  /** Кэш настроек получателя: TTL 30 с, инвалидация при PATCH настроек. */
  private readonly settingsCache = new Map<
    string,
    { until: number; settings: NotificationSettings }
  >();

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly userProfiles: UserProfileReader,
    @Inject(CHAT_MEMBERSHIP_READER) private readonly chatMembership: ChatMembershipReader,
    @Optional() private readonly accessRepo?: NotificationsAccessRepository,
    @Optional() private readonly privacy?: WebPushPrivacyService,
    @Optional() private readonly customSound?: CustomSoundService,
  ) {}

  /** Страница журнала уведомлений с поиском и автосменой раскладки (кроме дельты `afterSeq`, #1807). */
  async list(userId: string, query: ListNotificationsQuery): Promise<NotificationPage> {
    if (query.cursor !== undefined) parseNotificationSeqBigInt(query.cursor);
    const { rows, hasMore } = await listNotificationsWithLayout(this.repo, userId, query);
    return {
      items: await this.repo.toDtos(rows),
      nextCursor: hasMore && rows.length > 0 ? String(rows[rows.length - 1]!.seq) : null,
      lastSeq: rows.length > 0 ? Number(rows[0]!.seq) : 0,
    };
  }

  async summary(userId: string): Promise<NotificationSummary> {
    const counts = await this.repo.summary(userId);
    return { ...counts, attention: counts.urgent + counts.high + counts.medium };
  }

  /** Прочитать одно (E3 — осознанное гашение из карточки): любое, включая
   *  важное — ack-механики нет (ревизия модели 05.10), повторы гасит
   *  прочтение (repo.readOne + markReadBySource). Реальный переход в read
   *  эмитит notification.read — другие устройства владельца синхронят бейдж
   *  (D2); повторное чтение прочитанного — тишина (#267). */
  async readOne(userId: string, id: string): Promise<Notification> {
    const row = await this.txRunner.run(async (tx) => {
      const read = await this.repo.readOne(userId, id, tx);
      if (!read) return null;
      if (read.changed) {
        await this.emitRead(tx, userId, read.row.source_id, [read.row.id], read.row.source_type);
      }
      return read.row;
    });
    if (!row) throw DomainException.notFound('Notification not found');
    const [dto] = await this.repo.toDtos([row]);
    return dto!;
  }

  /** Журнал доставок (D6: когда и каким каналом уведомили). */
  async deliveries(userId: string, id: string): Promise<NotificationDelivery[]> {
    const row = await this.repo.findById(userId, id);
    if (!row) throw DomainException.notFound('Notification not found');
    return this.repo.deliveries(id);
  }

  /** Возвращает личные настройки уведомлений (с read-only метаданными серверного звука, если активен). */
  async settings(userId: string): Promise<NotificationSettings> {
    const persisted = (await this.repo.readSettings(userId)) ?? DEFAULT_NOTIFICATION_SETTINGS;
    return { ...persisted, customSound: this.customSound?.getConfigForUser(userId) ?? null };
  }

  /** Обновляет личные настройки уведомлений и сбрасывает кэш DND-гейта. */
  async updateSettings(
    userId: string,
    patch: Partial<UpdateNotificationSettingsBody>,
  ): Promise<NotificationSettings> {
    const settings = await this.repo.upsertSettings(userId, patch);
    this.settingsCache.delete(userId);
    return { ...settings, customSound: this.customSound?.getConfigForUser(userId) ?? null };
  }

  /**
   * Гейт серверной доставки (#1142): в окне «Не беспокоить» тост не уходит,
   * но строка журнала остаётся; срочное (`urgent`) пробивает DND (F6).
   */
  async shouldDeliver(userId: string, priority: string, at: Date = new Date()): Promise<boolean> {
    if (priority === 'urgent') return true;
    return !isDndActive(await this.settingsForDelivery(userId), at);
  }

  /** Пакетный гейт DND (#1278): кэш-хиты и промахи фиксируются в локальной Map до `await`. */
  async shouldDeliverBatch(
    items: ReadonlyArray<{ userId: string; priority: string }>,
    at: Date = new Date(),
  ): Promise<boolean[]> {
    const now = Date.now();
    const resolved = new Map<string, NotificationSettings>();
    const missSet = new Set<string>();
    for (const item of items) {
      if (item.priority === 'urgent' || resolved.has(item.userId)) continue;
      const cached = this.settingsCache.get(item.userId);
      if (cached && cached.until > now) resolved.set(item.userId, cached.settings);
      else missSet.add(item.userId);
    }
    if (missSet.size > 0) {
      const uniqueMisses = [...missSet];
      const loaded = await this.repo.readSettingsBatch(uniqueMisses);
      if (this.settingsCache.size + uniqueMisses.length > SETTINGS_CACHE_MAX) {
        this.settingsCache.clear();
      }
      for (const uid of uniqueMisses) {
        const settings = loaded.get(uid) ?? DEFAULT_NOTIFICATION_SETTINGS;
        resolved.set(uid, settings);
        if (this.settingsCache.size < SETTINGS_CACHE_MAX) {
          this.settingsCache.set(uid, { until: now + SETTINGS_TTL_MS, settings });
        }
      }
    }
    return items.map((item) =>
      item.priority === 'urgent'
        ? true
        : !isDndActive(resolved.get(item.userId) ?? DEFAULT_NOTIFICATION_SETTINGS, at),
    );
  }

  private async settingsForDelivery(userId: string): Promise<NotificationSettings> {
    const now = Date.now();
    const cached = this.settingsCache.get(userId);
    if (cached && cached.until > now) return cached.settings;

    const settings = (await this.repo.readSettings(userId)) ?? DEFAULT_NOTIFICATION_SETTINGS;
    if (this.settingsCache.size >= SETTINGS_CACHE_MAX) this.settingsCache.clear();
    this.settingsCache.set(userId, { until: now + SETTINGS_TTL_MS, settings });
    return settings;
  }

  /** Гашение по источнику (обработчик chat.message_read): журнал + будило.
   *  Повторы и журнал гасятся строго в своей области (`threadRootId`) до
   *  watermark'а (#770, #1624): чтение ленты не гасит тред и наоборот. */
  async markReadBySource(
    userId: string,
    sourceId: string,
    upToSeq: number,
    threadRootId?: string | null,
  ): Promise<number> {
    return this.txRunner.run(async (tx) => {
      const read = await this.repo.markReadBySource(userId, sourceId, upToSeq, tx, threadRootId);
      await this.repo.stopRepeats(userId, { conversationId: sourceId, upToSeq, threadRootId }, tx);
      if (read > 0) await this.emitRead(tx, userId, sourceId, null, 'conversation');
      return read;
    });
  }

  /** Открыта карточка сущности (#252): все её уведомления у пользователя
   *  прочитаны — «Требуют внимания» не висят вечно. Идемпотентно. */
  async readBySource(userId: string, sourceType: string, sourceId: string): Promise<number> {
    return this.txRunner.run(async (tx) => {
      const read = await this.repo.readByEntity(userId, sourceType, sourceId, tx);
      if (read > 0) await this.emitRead(tx, userId, sourceId, null, sourceType);
      return read;
    });
  }

  /** Стоп повторов по реакции получателя (C3, обработчик chat.reaction_added). */
  async stopRepeatsByReaction(userId: string, messageId: string): Promise<void> {
    await this.repo.stopRepeats(userId, { messageId });
  }

  /** Чистка по удалённому сообщению (#267): удаляем строки у всех получателей и эмитим `notification.read`. */
  async purgeByMessage(conversationId: string, messageId: string): Promise<number> {
    return this.txRunner.run(async (tx) => {
      const affected = [...new Set(await this.repo.deleteByMessage(messageId, tx))];
      for (const userId of affected)
        await this.emitRead(tx, userId, conversationId, null, 'conversation');
      return affected.length;
    });
  }

  /** Чистка по удалённой сущности (#252): удаляем строки у всех получателей и эмитим `notification.read`. */
  async purgeBySource(sourceType: string, sourceId: string): Promise<number> {
    return this.txRunner.run(async (tx) => {
      const affected = [...new Set(await this.repo.deleteBySource(sourceType, sourceId, tx))];
      for (const userId of affected) await this.emitRead(tx, userId, sourceId, null, sourceType);
      return affected.length;
    });
  }

  /** Чистка при потере участия (#311): удаляем строки у снятых пользователей и эмитим `notification.read`. */
  async purgeBySourceForUsers(
    sourceType: string,
    sourceId: string,
    userIds: string[],
  ): Promise<number> {
    if (userIds.length === 0) return 0;
    return this.txRunner.run(async (tx) => {
      const affected = [
        ...new Set(await this.repo.deleteBySourceForUsers(sourceType, sourceId, userIds, tx)),
      ];
      for (const userId of affected) await this.emitRead(tx, userId, sourceId, null, sourceType);
      return affected.length;
    });
  }

  /**
   * Пакетная чистка множества источников у набора пользователей в одной транзакции:
   * эмитит не более ОДНОГО `notification.read` (`sourceId: null`) на затронутого пользователя,
   * предотвращая шторм outbox/WS при смене видимости крупных проектов.
   */
  async purgeBySourcesForUsers(
    sourceType: string,
    sourceIds: readonly string[],
    userIds: readonly string[],
  ): Promise<number> {
    if (sourceIds.length === 0 || userIds.length === 0) return 0;
    if (!this.accessRepo) {
      let total = 0;
      for (const sourceId of sourceIds) {
        total += await this.purgeBySourceForUsers(sourceType, sourceId, [...userIds]);
      }
      return total;
    }
    const accessRepo = this.accessRepo;
    return this.txRunner.run(async (tx) => {
      const affected = await accessRepo.deleteBySourcesForUsers(sourceType, sourceIds, userIds, tx);
      for (const userId of affected) await this.emitRead(tx, userId, null, null, sourceType);
      return affected.length;
    });
  }

  /** Пакетная чистка множества источников у одного пользователя с одним `notification.read`. */
  async purgeByUserSources(
    sourceType: string,
    userId: string,
    sourceIds: readonly string[],
  ): Promise<boolean> {
    if (sourceIds.length === 0) return false;
    if (!this.accessRepo) {
      let removed = false;
      for (const sourceId of sourceIds) {
        if ((await this.purgeBySourceForUsers(sourceType, sourceId, [userId])) > 0) removed = true;
      }
      return removed;
    }
    const accessRepo = this.accessRepo;
    return this.txRunner.run(async (tx) => {
      const removed = await accessRepo.deleteByUserAndSources(sourceType, userId, sourceIds, tx);
      if (removed) await this.emitRead(tx, userId, null, null, sourceType);
      return removed;
    });
  }

  private async emitRead(
    tx: TransactionClient,
    userId: string,
    sourceId: string | null,
    notificationIds: string[] | null,
    sourceType?: string,
  ): Promise<void> {
    await this.eventBus.emit(
      tx,
      NOTIFICATION_EVENTS.READ,
      {
        userId,
        sourceId,
        ...(sourceType ? { sourceType } : {}),
        notificationIds,
        readAt: new Date().toISOString(),
      },
      { actorId: userId, aggregateType: 'notification', aggregateId: userId },
    );
  }

  /** Сборка строк журнала из события message_sent — тонкая обёртка над
   *  чистым сборщиком (`notification-builders.ts`): шов мокирования для
   *  хендлеров, как и обёртки порта чата ниже. */
  buildInsertsFromMessageEvent(
    event: MessageSentInsertEvent,
    state: ChatConversationState,
    threadWatcherIds: string[],
  ): NotificationInsert[] {
    return buildInsertsFromMessageEvent(event, state, threadWatcherIds);
  }

  /** Сборка строк журнала из события message_edited (правила первого тэга —
   *  в `notification-builders.ts`). */
  buildInsertsFromEditedEvent(
    event: MessageEditedInsertEvent,
    state: ChatConversationState,
    threadWatcherIds: readonly string[] = [],
    threadReadCursors?: ReadonlyMap<string, { lastReadSeq: number; lastReadAt: string | null }>,
  ): NotificationInsert[] {
    return buildInsertsFromEditedEvent(event, state, threadWatcherIds, threadReadCursors);
  }

  /** Обёртки порта чата для хендлеров (мокируются в тестах). */
  async conversationState(conversationId: string) {
    return this.chatMembership.conversationState(conversationId);
  }

  async threadWatcherIds(threadRootId: string) {
    return this.chatMembership.threadWatcherIds(threadRootId);
  }

  async threadReadCursors(threadRootId: string) {
    return this.chatMembership.threadReadCursors?.(threadRootId);
  }

  /** Имя актора для снапшота будила (правка: события без DTO автора). */
  async actorName(userId: string): Promise<string | null> {
    const [ref] = await this.userProfiles.findRefs([userId]);
    return ref?.displayName ?? null;
  }

  /** Актор с подписанным аватаром (#1325): Web Push и тосты показывают фото
   *  отправителя; tx передаётся при вызове внутри открытой транзакции (#1626),
   *  чтобы не открывать второе соединение пула поверх текущей. */
  async actorRef(userId: string, tx?: TransactionClient): Promise<UserRef | null> {
    const [ref] = await this.userProfiles.findRefs([userId], tx, {
      avatarTtlSeconds: PUSH_AVATAR_URL_TTL_SECONDS,
    });
    return ref ?? null;
  }

  /** Проверяет, нужно ли скрывать содержимое уведомления во всплывающих попапах (ADR-0064).
   *  Fail-closed: при невнедрённом `WebPushPrivacyService` возвращает `true` (как `WebPushService`). */
  shouldMask(row: Parameters<WebPushPrivacyService['shouldMask']>[0]): Promise<boolean> {
    return this.privacy ? this.privacy.shouldMask(row) : Promise.resolve(true);
  }
}
