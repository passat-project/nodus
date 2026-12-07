import { Injectable, Optional } from '@nestjs/common';
import { NOTIFICATION_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { WebPushQueue } from '../web-push.queue.js';

interface CompactBatchRecipient {
  notificationId: string;
  priority: string;
  silent?: boolean;
  attempt?: number;
}

interface LegacyBatchItem {
  snapshot?: {
    notificationId?: string;
    priority?: string;
    silent?: boolean;
  };
  attempt?: number;
}

interface DispatchBatchPayload {
  recipients?: CompactBatchRecipient[];
  items?: LegacyBatchItem[];
}

/**
 * Подписчик `notification.dispatch_batch` для доставки Web Push (#1283, ADR-0064):
 * при `> 1` получателе (групповые чаты, задачи с соисполнителями, массовые письма)
 * писатели эмитят пакетное событие `dispatch_batch` вместо одиночных `dispatch_requested`.
 * Хендлер вытаскивает все не-`low` и не-`silent` уведомления и ставит их пачкой
 * в `WebPushQueue` одним `addBulk`-вызовом (или no-op при `WEB_PUSH_ENABLED=false`).
 */
@Injectable()
export class DispatchBatchWebPushHandler implements DomainEventHandler<DispatchBatchPayload> {
  static readonly eventType = NOTIFICATION_EVENTS.DISPATCH_BATCH;

  constructor(
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly webPushQueue?: WebPushQueue,
  ) {}

  async handle(event: DomainEvent<DispatchBatchPayload>): Promise<void> {
    if (!this.webPushQueue) return;
    if (!(await this.featureFlags.isEnabled('notifications'))) return;

    const ids: string[] = [];
    const payload = event.payload;
    if (Array.isArray(payload?.recipients)) {
      for (const r of payload.recipients) {
        if (r.notificationId && r.priority !== 'low' && r.silent !== true) {
          ids.push(r.notificationId);
        }
      }
    } else if (Array.isArray(payload?.items)) {
      for (const item of payload.items) {
        const snap = item.snapshot;
        if (snap?.notificationId && snap.priority !== 'low' && snap.silent !== true) {
          ids.push(snap.notificationId);
        }
      }
    }

    if (ids.length > 0) {
      await this.webPushQueue.enqueueBatch(ids, 0);
    }
  }
}
