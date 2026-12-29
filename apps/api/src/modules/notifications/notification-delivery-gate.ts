import {
  isNotificationCategoryPushEnabled,
  isNotificationPaused,
  notificationCategoryOf,
  type NotificationSettings,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { isDndActive } from './dnd.js';
import { DEFAULT_NOTIFICATION_SETTINGS } from './notification-settings.repository.js';
import type { NotificationsRepository } from './notifications.repository.js';

/** Кэш настроек для гейта доставки: одно чтение на пачку уведомлений. */
const SETTINGS_TTL_MS = 30_000;
const SETTINGS_CACHE_MAX = 1_000;

/**
 * Инкапсулирует кэш личных настроек уведомлений (с защитой от гонок по эпохе)
 * и гейт серверной доставки с учётом DND, паузы фокуса и матрицы категорий (#1142, #1278, #2021).
 */
export class NotificationDeliveryGate {
  /** Кэш настроек получателя: TTL 30 с, защита от гонки чтение/запись через эпоху. */
  private readonly cache = new Map<string, { until: number; settings: NotificationSettings }>();
  /** Монотонный счётчик инвалидаций кэша (защита от записи устаревших данных после `await`). */
  private epoch = 0;

  constructor(
    private readonly repo: Pick<NotificationsRepository, 'readSettings' | 'readSettingsBatch'>,
  ) {}

  /** Инвалидирует запись пользователя и увеличивает эпоху кэша после `updateSettings`. */
  invalidate(userId: string): void {
    this.epoch += 1;
    this.cache.delete(userId);
  }

  /** Проверяет пропуск всплывающего/push-уведомления с учётом DND, паузы фокуса и матрицы категорий. */
  isPushAllowed(
    settings: NotificationSettings,
    priority: string,
    at: Date,
    meta?: { kind?: string; sourceType?: string | null },
  ): boolean {
    if (priority === 'urgent') return true;
    if (isDndActive(settings, at)) return false;
    if (isNotificationPaused(settings.pauseUntil, at)) return false;
    if (meta?.kind) {
      const category = notificationCategoryOf(meta.kind, meta.sourceType, priority);
      if (!isNotificationCategoryPushEnabled(settings.categories, category)) return false;
    }
    return true;
  }

  /** Вытесняет старейшие записи кэша при переполнении (вместо массового `clear()`). */
  private setCached(userId: string, until: number, settings: NotificationSettings): void {
    this.cache.delete(userId);
    while (this.cache.size >= SETTINGS_CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(userId, { until, settings });
  }

  /** Читает настройки пользователя из кэша или БД (поддерживает активную транзакцию `tx`). */
  async settingsForDelivery(userId: string, tx?: TransactionClient): Promise<NotificationSettings> {
    const now = Date.now();
    const cached = this.cache.get(userId);
    if (cached && cached.until > now) return cached.settings;

    const readEpoch = this.epoch;
    const settings =
      (tx ? await this.repo.readSettings(userId, tx) : await this.repo.readSettings(userId)) ??
      DEFAULT_NOTIFICATION_SETTINGS;
    if (this.epoch === readEpoch) {
      this.setCached(userId, now + SETTINGS_TTL_MS, settings);
    }
    return settings;
  }

  /** Гейт доставки одного уведомления (срочное пробивает всё). */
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
      const cached = this.cache.get(item.userId);
      if (cached && cached.until > now) resolved.set(item.userId, cached.settings);
      else missSet.add(item.userId);
    }
    if (missSet.size > 0) {
      const readEpoch = this.epoch;
      const uniqueMisses = [...missSet];
      const loaded = tx
        ? await this.repo.readSettingsBatch(uniqueMisses, tx)
        : await this.repo.readSettingsBatch(uniqueMisses);
      const canCache = this.epoch === readEpoch;
      for (const uid of uniqueMisses) {
        const settings = loaded.get(uid) ?? DEFAULT_NOTIFICATION_SETTINGS;
        resolved.set(uid, settings);
        if (canCache) {
          this.setCached(uid, now + SETTINGS_TTL_MS, settings);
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
}
