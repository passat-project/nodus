import { Injectable } from '@nestjs/common';
import type { DomainEvent, DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsService } from '../notifications.service.js';

interface MessageReadPayload {
  conversationId: string;
  userId: string;
  upToSeq: number;
  /** Область чтения (#1624): `null` — лента, `uuid` — тред, `undefined` — старое событие без фильтра. */
  threadRootId?: string | null;
}

/**
 * Подписчик `chat.message_read` (#100, #1624): вход в источник гасит журнал
 * этого пользователя по беседе в своей области (`thread_root_id`) до watermark
 * и останавливает срочные повторы. Идемпотентно: повторное гашение — no-op.
 */
@Injectable()
export class MessageReadHandler implements DomainEventHandler<MessageReadPayload> {
  static readonly eventType = 'chat.message_read';

  constructor(
    private readonly service: NotificationsService,
    private readonly featureFlags: FeatureFlagService,
  ) {}

  async handle(event: DomainEvent<MessageReadPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const { conversationId, userId, upToSeq, threadRootId } = event.payload;
    if (!conversationId || !userId || typeof upToSeq !== 'number') return;
    // Передаём `threadRootId` как есть (без `?? null`): `undefined` сохраняет
    // обратную совместимость со старыми событиями без этого поля (#1624).
    await this.service.markReadBySource(userId, conversationId, upToSeq, threadRootId);
  }
}
