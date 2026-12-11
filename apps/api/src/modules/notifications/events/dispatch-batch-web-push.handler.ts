import { Injectable, Optional } from '@nestjs/common';
import { NOTIFICATION_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { WebPushQueue } from '../web-push.queue.js';
import { WebPushRepository } from '../web-push.repository.js';

interface CompactBatchRecipient {
  notificationId: string;
  userId?: string;
  priority: string;
  silent?: boolean;
  attempt?: number;
}

interface LegacyBatchItem {
  snapshot?: {
    notificationId?: string;
    userId?: string;
    priority?: string;
    silent?: boolean;
  };
  attempt?: number;
}

interface DispatchBatchPayload {
  recipients?: CompactBatchRecipient[];
  items?: LegacyBatchItem[];
}

/** Кандидат на фоновую отправку Web Push из пакетного события. */
interface WebPushCandidate {
  notificationId: string;
  userId?: string;
}

/**
 * Подписчик `notification.dispatch_batch` для доставки Web Push (#1283, ADR-0064, #1439):
 * при `> 1` получателе (групповые чаты, задачи с соисполнителями, массовые письма)
 * писатели эмитят пакетное событие `dispatch_batch` вместо одиночных `dispatch_requested`.
 * Хендлер отбирает не-`low` и не-`silent` уведомления, одним индексным батч-запросом
 * (`findSubscribedUserIds`) отсеивает пользователей без активных push-подписок и ставит
 * в `WebPushQueue` только реальных получателей (или мгновенный no-op при `WEB_PUSH_ENABLED=false`).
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

    const candidates: WebPushCandidate[] = [];
    const payload = event.payload;
    if (Array.isArray(payload?.recipients)) {
      for (const r of payload.recipients) {
        if (r.notificationId && r.priority !== 'low' && r.silent !== true) {
          candidates.push({ notificationId: r.notificationId, userId: r.userId });
        }
      }
    } else if (Array.isArray(payload?.items)) {
      for (const item of payload.items) {
        const snap = item.snapshot;
        if (snap?.notificationId && snap.priority !== 'low' && snap.silent !== true) {
          candidates.push({ notificationId: snap.notificationId, userId: snap.userId });
        }
      }
    }

    if (candidates.length === 0) return;

    let ids: string[];
    if (this.pushRepo) {
      // Одним запросом узнаём, у кого из получателей реально есть push-подписка (#1439).
      // Кандидатов без `userId` (редкий legacy-payload) пропускаем как раньше, чтобы не терять пуши.
      const userIds = candidates.map((c) => c.userId).filter((uid): uid is string => Boolean(uid));
      const subscribed =
        userIds.length > 0 ? await this.pushRepo.findSubscribedUserIds(userIds) : new Set<string>();
      ids = candidates
        .filter((c) => !c.userId || subscribed.has(c.userId))
        .map((c) => c.notificationId);
    } else {
      ids = candidates.map((c) => c.notificationId);
    }

    if (ids.length > 0) {
      await this.webPushQueue.enqueueBatch(ids, 0);
    }
  }
}
