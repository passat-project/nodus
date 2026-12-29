import { Injectable, Optional } from '@nestjs/common';
import { isWebPushExcludedKind, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';
import { WebPushQueue } from '../web-push.queue.js';
import { WebPushRepository } from '../web-push.repository.js';

interface DispatchPayload {
  snapshot: {
    notificationId: string;
    userId: string;
    priority: string;
    kind: string;
    sourceId: string;
    conversationId: string | null;
    conversationTitle: string | null;
    messageId: string | null;
    threadRootId: string | null;
    preview: string | null;
    silent?: boolean;
  };
  attempt: number;
  seq: number;
}

/**
 * Подписчик `notification.dispatch_requested` — единая точка входа диспетчера
 * каналов (каталог событий): фиксирует доставку в журнале (channel='ws' при
 * первой, 'repeat' при повторе — C11/D6) и для важного С ПОДТВЕРЖДЕНИЕМ
 * (#177) планирует BullMQ-повторы; важное без requireAck повторов не имеет.
 * Само WS-будило — конвейер outbox → RedisStreamPublisher → gateway
 * (это событие расходится как любое доменное; хендлер только журналирует).
 * Идемпотентность: повторная доставка события пишет дубль записи deliveries?
 * — нет: запись доставки не влияет на клиентский эффект (gateway дубли
 * безвредны), дубль строки допустим для at-least-once-журнала.
 */
@Injectable()
export class DispatchHandler implements DomainEventHandler<DispatchPayload> {
  static readonly eventType = 'notification.dispatch_requested';

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly repeats: UrgentRepeatQueue,
    private readonly featureFlags: FeatureFlagService,
    @Optional() private readonly webPushQueue?: WebPushQueue,
    @Optional() private readonly pushRepo?: WebPushRepository,
  ) {}

  async handle(event: DomainEvent<DispatchPayload>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const { snapshot, attempt } = event.payload;
    if (!snapshot?.notificationId) return;

    // #267: строка могла быть вычищена чисткой удалённого сообщения (гонка
    // порядка событий: dispatch_requested обработан после purge) — доставка
    // не нужна, тихий пропуск иначе FK-нарушение уводит событие в вечный
    // ретрай диспетчера.
    const alive = await this.repo.findById(snapshot.userId, snapshot.notificationId);
    if (!alive) return;

    // #771: прочтение могло обогнать диспетчер (read-before-dispatch) —
    // прочитанное не доставляем и не журналируем как ws-доставку.
    if (alive.read_at != null) return;

    await this.txRunner.run(async (tx) => {
      await this.repo.recordDelivery(
        snapshot.notificationId,
        attempt === 0 ? 'ws' : 'repeat',
        attempt,
        tx,
      );
      // Ответ/реакция/прочтение остановили повторы до этой доставки (#770).
      if (snapshot.priority === 'urgent' && attempt === 0 && alive.repeats_stopped_at == null) {
        await this.repeats.enqueue(snapshot.notificationId);
      }
    });

    // Web Push (#1283, ADR-0064, #1439): постановка в фоновую BullMQ-очередь вне транзакции БД,
    // чтобы внешние HTTPS-вызовы APNs/FCM никогда не блокировали EventDispatcher.
    // Предфильтр `findSubscribedUserIds` не плодит холостые задачи для пользователей без подписок.
    const webPushEnabled =
      this.webPushQueue &&
      (typeof this.webPushQueue.isConfigured !== 'function' || this.webPushQueue.isConfigured());
    // Исключённые типы (правки сообщений #1624 и предупреждения «скоро срок» #1676)
    // на телефон не отправляются никогда — см. WEB_PUSH_EXCLUDED_KINDS.
    const kind = alive.kind ?? snapshot.kind;
    // При серверной тишине (`snapshot.silent === true`: DND, пауза фокуса или выключен пуш категории)
    // не ставим задачу в Web Push — кроме срочных (`urgent`), которые пробивают всё (#2021).
    const suppressed = snapshot.silent === true && alive.priority !== 'urgent';
    if (webPushEnabled && alive.priority !== 'low' && !suppressed && !isWebPushExcludedKind(kind)) {
      const hasSubscription = this.pushRepo
        ? (await this.pushRepo.findSubscribedUserIds([snapshot.userId])).has(snapshot.userId)
        : true;
      if (hasSubscription) {
        const isChat = (alive.conversation_id ?? snapshot.conversationId) != null;
        await this.webPushQueue!.enqueue(
          {
            notificationId: alive.id,
            userId: snapshot.userId,
            priority: alive.priority,
            isChat,
          },
          attempt,
        );
      }
    }
  }
}
