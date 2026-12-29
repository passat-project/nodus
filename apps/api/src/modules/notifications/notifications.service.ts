import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  isNotificationCategoryPushEnabled,
  isNotificationPaused,
  NOTIFICATION_EVENTS,
  notificationCategoryOf,
  type ListNotificationsQuery,
  type Notification,
  type NotificationDelivery,
  type NotificationKind,
  type NotificationPage,
  type NotificationSettings,
  type NotificationSummary,
  type UpdateNotificationSettingsBody,
  type UserRef,
} from '@nodus/contracts';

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
  type ChatThreadReadCursor,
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
  /** Кэш настроек получателя: TTL 30 с, защита от гонки чтение/запись через эпоху. */
  private readonly settingsCache = new Map<
    string,
    { until: number; settings: NotificationSettings }
  >();
  /** Монотонный счётчик инвалидаций кэша настроек (защита от записи устаревших данных после `await`). */
  private settingsCacheEpoch = 0;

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

  /** Страница журнала уведомлений с поиском, автосменой раскладки и фильтром категорий колокольчика (#1807, #2021). */
  async list(userId: string, query: ListNotificationsQuery): Promise<NotificationPage> {
    if (query.cursor !== undefined) parseNotificationSeqBigInt(query.cursor);
    const categories =
      query.filter !== 'all' ? (await this.settingsForDelivery(userId)).categories : undefined;
    const { rows, hasMore } = await listNotificationsWithLayout(
      this.repo,
      userId,
      query,
      categories,
    );
    return {
      items: await this.repo.toDtos(rows),
      nextCursor: hasMore && rows.length > 0 ? String(rows[rows.length - 1]!.seq) : null,
      lastSeq: rows.length > 0 ? Number(rows[0]!.seq) : 0,
    };
  }

  async summary(userId: string): Promise<NotificationSummary> {
    const categories = (await this.settingsForDelivery(userId)).categories;
    const counts = await this.repo.summary(userId, categories);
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

  /** Обновляет личные настройки уведомлений и outbox-событие в одной транзакции (I9),
   *  инвалидируя кэш со сменой эпохи для защиты от гонки параллельных чтений (#2021). */
  async updateSettings(
    userId: string,
    patch: Partial<UpdateNotificationSettingsBody>,
  ): Promise<NotificationSettings> {
    const settings = await this.txRunner.run(async (tx) => {
      const updated = await this.repo.upsertSettings(userId, patch, tx);
      if (patch.categories !== undefined) {
        await this.emitRead(tx, userId, null, null);
      }
      return updated;
    });
    this.settingsCacheEpoch += 1;
    this.settingsCache.delete(userId);
    return { ...settings, customSound: this.customSound?.getConfigForUser(userId) ?? null };
  }

  /** Проверяет пропуск всплывающего/push-уведомления с учётом DND, паузы фокуса и матрицы категорий (#1142, #2021). */
  private isPushAllowed(
    settings: NotificationSettings,
    priority: string,
    at: Date,
    meta?: { kind?: string; sourceType?: string | null },
  ): boolean {
    if (priority === 'urgent') return true;
    if (isDndActive(settings, at)) return false;
    if (isNotificationPaused(settings.pauseUntil, at)) return false;
    if (meta?.kind) {
      const category = notificationCategoryOf(meta.kind, meta.sourceType);
      if (!isNotificationCategoryPushEnabled(settings.categories, category)) return false;
    }
    return true;
  }

  /**
   * Гейт серверной доставки (#1142, #2021): в окне «Не беспокоить», во время «Паузы»
   * или при выключенном пуше категории тост/попап/Web Push не уходит, но строка
   * журнала остаётся; срочное (`urgent`) пробивает всё (F6).
   * При вызове внутри активной транзакции принимает `tx`, чтобы не занимать второе соединение пула.
   */
  async shouldDeliver(
    userId: string,
    priority: string,
    at: Date = new Date(),
    meta?: { kind?: string; sourceType?: string | null },
    tx?: TransactionClient,
  ): Promise<boolean> {
    if (priority === 'urgent') return true;
    return this.isPushAllowed(await this.settingsForDelivery(userId, tx), priority, at, meta);
  }

  /** Пакетный гейт DND, фокуса и категорий (#1278, #2021): кэш-хиты и промахи фиксируются до `await`,
   *  а запись в кэш защищена эпохой от гонки с параллельным `updateSettings`. */
  async shouldDeliverBatch(
    items: ReadonlyArray<{
      userId: string;
      priority: string;
      kind?: string;
      sourceType?: string | null;
    }>,
    at: Date = new Date(),
    tx?: TransactionClient,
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
      const epoch = this.settingsCacheEpoch;
      const uniqueMisses = [...missSet];
      const loaded = tx
        ? await this.repo.readSettingsBatch(uniqueMisses, tx)
        : await this.repo.readSettingsBatch(uniqueMisses);
      const canCache = this.settingsCacheEpoch === epoch;
      if (canCache && this.settingsCache.size + uniqueMisses.length > SETTINGS_CACHE_MAX) {
        this.settingsCache.clear();
      }
      for (const uid of uniqueMisses) {
        const settings = loaded.get(uid) ?? DEFAULT_NOTIFICATION_SETTINGS;
        resolved.set(uid, settings);
        if (canCache && this.settingsCache.size < SETTINGS_CACHE_MAX) {
          this.settingsCache.set(uid, { until: now + SETTINGS_TTL_MS, settings });
        }
      }
    }
    return items.map((item) =>
      this.isPushAllowed(
        resolved.get(item.userId) ?? DEFAULT_NOTIFICATION_SETTINGS,
        item.priority,
        at,
        item,
      ),
    );
  }

  private async settingsForDelivery(
    userId: string,
    tx?: TransactionClient,
  ): Promise<NotificationSettings> {
    const now = Date.now();
    const cached = this.settingsCache.get(userId);
    if (cached && cached.until > now) return cached.settings;

    const epoch = this.settingsCacheEpoch;
    const settings =
      (tx ? await this.repo.readSettings(userId, tx) : await this.repo.readSettings(userId)) ??
      DEFAULT_NOTIFICATION_SETTINGS;
    if (this.settingsCacheEpoch === epoch) {
      if (this.settingsCache.size >= SETTINGS_CACHE_MAX) this.settingsCache.clear();
      this.settingsCache.set(userId, { until: now + SETTINGS_TTL_MS, settings });
    }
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

  /** Автогашение устаревших уведомлений заданных `kinds` по сущности у всех затронутых (#2021):
   *  например, при закрытии задачи или переносе её срока в будущее.
   *  При передаче `tx` выполняется внутри уже открытой транзакции вызывающего обработчика. */
  async markReadBySourceKinds(
    sourceType: string,
    sourceId: string,
    kinds: readonly NotificationKind[],
    tx?: TransactionClient,
  ): Promise<number> {
    if (kinds.length === 0) return 0;
    const execute = async (client: TransactionClient): Promise<number> => {
      const affected = await this.repo.markReadBySourceKinds(sourceType, sourceId, kinds, client);
      for (const userId of affected) {
        await this.emitRead(client, userId, sourceId, null, sourceType);
      }
      return affected.length;
    };
    return tx ? execute(tx) : this.txRunner.run(execute);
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
    threadReadCursors?: ReadonlyMap<string, ChatThreadReadCursor>,
  ): NotificationInsert[] {
    return buildInsertsFromMessageEvent(event, state, threadWatcherIds, threadReadCursors);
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
