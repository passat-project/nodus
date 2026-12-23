import { Injectable } from '@nestjs/common';
import { DIRECTORY_EVENTS, type DomainEvent, type DomainEventHandler } from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { NotificationsDeactivationRepository } from '../notifications-deactivation.repository.js';
import { UrgentRepeatQueue } from '../urgent-repeat.queue.js';

interface UserDeactivatedPayload {
  userId?: string;
}

/**
 * Увольнение сотрудника (#1786): проактивно гасит все открытые срочные
 * уведомления (repeats_stopped_at) и best-effort снимает их отложенные задания
 * повторов из BullMQ. Страховочный guard в `UrgentRepeatWorker.remind()`
 * закрывает гонку, если job всё же успел выполниться.
 */
@Injectable()
export class UserDeactivatedUrgentRepeatHandler implements DomainEventHandler<UserDeactivatedPayload> {
  static readonly eventType = DIRECTORY_EVENTS.USER_DEACTIVATED;

  constructor(
    private readonly repo: NotificationsDeactivationRepository,
    private readonly txRunner: TransactionRunner,
    private readonly repeats: UrgentRepeatQueue,
  ) {}

  async handle(event: DomainEvent<UserDeactivatedPayload>): Promise<void> {
    const userId = event.payload?.userId;
    if (typeof userId !== 'string' || !userId) return;
    const notificationIds = await this.txRunner.run((tx) =>
      this.repo.stopUrgentRepeatsForUser(userId, tx),
    );
    if (notificationIds.length > 0) await this.repeats.cancelMany(notificationIds);
  }
}
