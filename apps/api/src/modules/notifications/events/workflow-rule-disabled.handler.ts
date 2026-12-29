import { randomUUID } from 'node:crypto';

import { Injectable, Optional } from '@nestjs/common';
import {
  NOTIFICATION_EVENTS,
  RULE_LIMITS,
  WORKFLOW_EVENTS,
  workflowRuleDisabledPayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Автоотключение правила процесса (#448): `workflow.rule_disabled` пишет
 * уведомление владельцу правила — «правило отключилось после серии сбоев,
 * проверьте журнал и включите снова». Источник строки — маршрут (`workflow`):
 * клик в колокольчике ведёт к настройке типа. Журнал + dispatch_requested в
 * одной транзакции (канон message-sent.handler); дедуп повторной доставки —
 * (event_id, user_id). Владельца нет — уведомлять некого.
 */
@Injectable()
export class WorkflowRuleDisabledHandler {
  static readonly eventType = WORKFLOW_EVENTS.RULE_DISABLED;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly logger: PinoLogger,
    @Optional() private readonly notifications?: NotificationsService,
  ) {
    this.logger.setContext(WorkflowRuleDisabledHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const parsed = workflowRuleDisabledPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger.warn(
        { eventId: event.id, err: parsed.error },
        'notifications: payload автоотключения правила не разобрался — уведомление не пишем',
      );
      return;
    }
    const { workflowId, ruleId, ruleName, ownerId } = parsed.data;
    if (!ownerId) return;
    const subjectTitle = ruleName;
    const preview = `Правило отключено после ${RULE_LIMITS.failuresToDisable} сбоев подряд`;

    // Предвычисляем гейт доставки ДО открытия транзакции `txRunner.run` (без вложенного пула, #2021).
    const deliver = this.notifications
      ? await this.notifications.shouldDeliver(ownerId, KIND_PRIORITY['rule_disabled'], undefined, {
          kind: 'rule_disabled',
          sourceType: 'workflow',
        })
      : true;

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        [
          {
            id: randomUUID(),
            user_id: ownerId,
            priority: KIND_PRIORITY['rule_disabled'],
            kind: 'rule_disabled',
            source_type: 'workflow',
            source_id: workflowId,
            source_seq: 0n,
            rule_id: ruleId,
            actor_id: null,
            preview,
            subject_title: subjectTitle,
            urgent_text: null,
            conversation_id: null,
            conversation_title: null,
            message_id: null,
            thread_root_id: null,
            event_id: event.id,
          },
        ],
        tx,
      );
      for (const row of created) {
        await this.eventBus.emit(
          tx,
          NOTIFICATION_EVENTS.DISPATCH_REQUESTED,
          {
            snapshot: {
              notificationId: row.id,
              userId: row.user_id,
              priority: row.priority,
              kind: row.kind,
              sourceId: row.source_id,
              sourceType: 'workflow',
              conversationId: null,
              conversationTitle: null,
              messageId: null,
              threadRootId: null,
              preview: row.preview,
              subjectTitle,
              actorName: null,
              silent: !deliver,
            },
            attempt: 0,
            seq: Number(row.seq),
          },
          { actorId: null, aggregateType: 'notification', aggregateId: row.id },
        );
      }
    });
  }
}
