import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import type { DomainEvent, DomainEventHandler } from '@nodus/contracts';
import type { Redis } from 'ioredis';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { REDIS_CLIENT } from '../../../core/redis/redis.module.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { isMemberEffectivelyMuted } from '../priority-resolver.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

interface ReactionPayload {
  conversationId: string;
  messageId: string;
  emoji: string;
  userId: string;
  messageAuthorId?: string;
  messageSeq?: number;
  threadRootId?: string | null;
  messagePreview?: string | null;
  conversationTitle?: string | null;
  conversationType?: string;
}

/** Окно антиспам-дедупа «поставил → снял → поставил» (10 минут, как в Telegram Desktop). */
const REACTION_DEDUP_TTL_SECONDS = 600;
const REACTION_DEDUP_MEM_MAX = 5_000;

/** Формирует компактный текст уведомления о реакции («👍 «Текст сообщения…»»). */
function formatReactionPreview(emoji: string, messagePreview?: string | null): string {
  const clean = messagePreview?.trim();
  const raw = clean ? `${emoji} «${clean}»` : `${emoji} Реакция на ваше сообщение`;
  return raw.length > 160 ? `${raw.slice(0, 159)}…` : raw;
}

/**
 * Подписчик `chat.reaction_added` (#100, #1845):
 * 1) реакция получателя на срочное сообщение останавливает его повторы (C3);
 * 2) если другой сотрудник отреагировал на сообщение автора и у автора включена
 *    категория `reactions` (колокольчик, пуши или панель задач), а беседа не заглушена, —
 *    проверяет 10-минутный Redis-дедуп мигания, создаёт уведомление `chat.reaction`
 *    (`medium`, `source_seq = 0n`) и запускает доставку.
 */
@Injectable()
export class ReactionAddedHandler implements DomainEventHandler<ReactionPayload> {
  static readonly eventType = 'chat.reaction_added';

  /** Ограниченный in-memory TTL-фолбэк дедупа мигания, если Redis недоступен. */
  private readonly memoryDedup = new Map<string, number>();

  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly repo?: NotificationsRepository,
    @Optional() private readonly txRunner?: TransactionRunner,
    @Optional() private readonly eventBus?: EventBus,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  /**
   * Захватывает 10-минутный ключ антиспам-дедупа `(recipientId, messageId, actorId)`:
   * возвращает `true`, если уведомление можно отправлять, и `false`, если этот же
   * пользователь уже мигал реакцией на это же сообщение в последние 10 минут
   * (даже если прошлая реакция была снята и строка удалена из `notifications`).
   */
  private async claimReactionDedupSlot(
    recipientId: string,
    messageId: string,
    actorId: string,
  ): Promise<boolean> {
    const key = `nodus:notify:reaction-dedup:${recipientId}:${messageId}:${actorId}`;
    if (this.redis && this.redis.status === 'ready') {
      try {
        const res = await this.redis.set(key, '1', 'EX', REACTION_DEDUP_TTL_SECONDS, 'NX');
        return res === 'OK';
      } catch {
        // Ошибка Redis не роняет обработку — падаем на локальный ограниченный кэш.
      }
    }
    const now = Date.now();
    const expiresAt = this.memoryDedup.get(key);
    if (expiresAt !== undefined && expiresAt > now) return false;
    if (this.memoryDedup.size >= REACTION_DEDUP_MEM_MAX) {
      for (const [k, exp] of this.memoryDedup) {
        if (exp <= now || this.memoryDedup.size >= REACTION_DEDUP_MEM_MAX) {
          this.memoryDedup.delete(k);
        }
        if (this.memoryDedup.size < REACTION_DEDUP_MEM_MAX) break;
      }
    }
    this.memoryDedup.set(key, now + REACTION_DEDUP_TTL_SECONDS * 1_000);
    return true;
  }

  async handle(event: DomainEvent<ReactionPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const payload = event.payload;
    if (!payload?.messageId || !payload?.userId) return;

    // 1. Реакция получателя останавливает его срочные повторы (C3).
    await this.service.stopRepeatsByReaction(payload.userId, payload.messageId);

    // 2. Уведомление автору сообщения о чужой реакции (#1845).
    const recipientId = payload.messageAuthorId;
    if (
      !recipientId ||
      recipientId === payload.userId ||
      !payload.conversationId ||
      !this.repo ||
      !this.txRunner ||
      !this.eventBus
    ) {
      return;
    }

    // Используем кэшированные настройки (30с TTL), чтобы не бить в Postgres на каждую реакцию.
    const settings =
      typeof this.service.settingsForDelivery === 'function'
        ? await this.service.settingsForDelivery(recipientId)
        : await this.service.settings(recipientId);
    const rule = settings.categories.reactions;
    if (!rule.bell && !rule.push && !rule.taskbar) return;

    // Точечное чтение состояния 1 участника по PK без выгрузки всей беседы (170+ строк).
    let member =
      typeof this.service.memberState === 'function'
        ? await this.service.memberState(payload.conversationId, recipientId)
        : null;
    let convType = payload.conversationType;
    let convTitle = payload.conversationTitle;
    if (!member || !convType) {
      const state = await this.service.conversationState(payload.conversationId);
      if (!state) return;
      member = member ?? state.members.find((m) => m.userId === recipientId) ?? null;
      convType = convType ?? state.type;
      convTitle = convTitle ?? state.title;
    }
    if (!member) return;
    if (member.following === false) return;
    // Заглушённая беседа (`muted` / `mutedUntil`) не присылает пуши и колокольчик на реакции;
    // в режиме `sound_only` (muted=false) уведомление проходит штатно (без звука на клиенте).
    if (isMemberEffectivelyMuted(member)) return;

    // Антиспам-дедуп мигания реакциями («поставил → снял → поставил» за 10 мин, #1845).
    const claimed = await this.claimReactionDedupSlot(
      recipientId,
      payload.messageId,
      payload.userId,
    );
    if (!claimed) return;

    const masked = await resolveBatchMasked(this.service, {
      sourceType: 'conversation',
      sourceId: payload.conversationId,
      conversationId: payload.conversationId,
    });
    const preview = formatReactionPreview(payload.emoji, payload.messagePreview);
    const conversationTitle = convType === 'direct' ? null : (convTitle ?? null);

    await this.txRunner.run(async (tx) => {
      const created = await this.repo!.createFromEvent(
        [
          {
            id: randomUUID(),
            user_id: recipientId,
            priority: 'medium',
            kind: 'chat.reaction',
            source_type: 'conversation',
            source_id: payload.conversationId,
            // source_seq=0n + фильтр `kind <> 'chat.reaction'` в `markReadBySource`:
            // реакции часто ставят на старые уже прочитанные сообщения (#1845).
            source_seq: 0n,
            actor_id: payload.userId,
            preview,
            urgent_text: null,
            conversation_id: payload.conversationId,
            conversation_title: conversationTitle,
            message_id: payload.messageId,
            thread_root_id: payload.threadRootId ?? null,
            event_id: event.id,
          },
        ],
        tx,
      );
      if (created.length === 0) return;
      await dispatchCreatedNotifications({
        tx,
        created,
        service: this.service,
        repo: this.repo!,
        eventBus: this.eventBus!,
        actorId: payload.userId,
        actorName: null,
        masked,
        aggregateId: payload.messageId,
      });
    });
  }
}
