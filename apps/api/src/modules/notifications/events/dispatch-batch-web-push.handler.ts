import { Injectable, Optional } from '@nestjs/common';
import {
  isWebPushExcludedKind,
  NOTIFICATION_EVENTS,
  type DomainEvent,
  type DomainEventHandler,
} from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { WebPushQueue, type WebPushEnqueueItem } from '../web-push.queue.js';
import { WebPushRepository } from '../web-push.repository.js';

interface CompactBatchRecipient {
  notificationId: string;
  userId?: string;
  priority: string;
  kind?: string;
  silent?: boolean;
  attempt?: number;
}

interface LegacyBatchItem {
  snapshot?: {
    notificationId?: string;
    userId?: string;
    priority?: string;
    kind?: string;
    conversationId?: string | null;
    silent?: boolean;
  };
  attempt?: number;
}

interface DispatchBatchPayload {
  shared?: {
    conversationId?: string | null;
  };
  recipients?: CompactBatchRecipient[];
  items?: LegacyBatchItem[];
}

/**
 * Подписчик `notification.dispatch_batch` для доставки Web Push (#1283, #1624, ADR-0064):
 * при `> 1` получателе (групповые чаты, задачи с соисполнителями, массовые письма)
 * писатели эмитят пакетное событие `dispatch_batch` вместо одиночных `dispatch_requested`.
 * Хендлер отбирает не-`low`, не-`silent` и не входящие в `WEB_PUSH_EXCLUDED_KINDS`
 * (`chat.message_edited`, `task.deadline_soon`) уведомления,
 * одним индексным батч-запросом (`findSubscribedUserIds`) отсеивает пользователей без
 * активных push-подписок и ставит реальных получателей с метаданными для `delay`.
 */
@Injectable()
export class DispatchBatchWebPushHandler implements DomainEventHandler<DispatchBatchPayload> {
  static readonly eventType = NOTIFICATION_EVENTS.DISPATCH_BATCH;

  constructor(
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly webPushQueue?: WebPushQueue,
    @Optional() private readonly pushRepo?: WebPushRepository,
  ) {}

  async handle(event: DomainEvent<DispatchBatchPayload>): Promise<void> {
    if (!this.webPushQueue) return;
    if (typeof this.webPushQueue.isConfigured === 'function' && !this.webPushQueue.isConfigured()) {
      return;
    }
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const candidates: WebPushEnqueueItem[] = [];
    const payload = event.payload;
    if (Array.isArray(payload?.recipients)) {
      const isChat = payload.shared?.conversationId != null;
      for (const r of payload.recipients) {
        if (
          r.notificationId &&
          r.priority !== 'low' &&
          r.silent !== true &&
          !isWebPushExcludedKind(r.kind)
        ) {
          candidates.push({
            notificationId: r.notificationId,
            userId: r.userId,
            priority: r.priority,
            isChat,
          });
        }
      }
    } else if (Array.isArray(payload?.items)) {
      for (const item of payload.items) {
        const snap = item.snapshot;
        if (
          snap?.notificationId &&
          snap.priority !== 'low' &&
          snap.silent !== true &&
          !isWebPushExcludedKind(snap.kind)
        ) {
          candidates.push({
            notificationId: snap.notificationId,
            userId: snap.userId,
            priority: snap.priority,
            isChat: snap.conversationId != null,
          });
        }
      }
    }

    if (candidates.length === 0) return;

    let items: WebPushEnqueueItem[];
    if (this.pushRepo) {
      // Одним запросом узнаём, у кого из получателей реально есть push-подписка (#1439).
      // Кандидатов без `userId` (редкий legacy-payload) пропускаем как раньше, чтобы не терять пуши.
      const userIds = candidates.map((c) => c.userId).filter((uid): uid is string => Boolean(uid));
      const subscribed =
        userIds.length > 0 ? await this.pushRepo.findSubscribedUserIds(userIds) : new Set<string>();
      items = candidates.filter((c) => !c.userId || subscribed.has(c.userId));
    } else {
      items = candidates;
    }

    if (items.length > 0) {
      await this.webPushQueue.enqueueBatch(items, 0);
    }
  }
}
