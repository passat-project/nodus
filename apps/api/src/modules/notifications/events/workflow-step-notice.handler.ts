import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  NOTIFICATION_EVENTS,
  WORKFLOW_EVENTS,
  workflowStepNoticePayloadSchema,
  type DomainEvent,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import {
  LETTER_VISIBILITY_READER,
  type LetterVisibilityReader,
} from '../../correspondence/ports/letter-visibility.port.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  TASK_FORMULA_VALUES,
  type TaskFormulaValues,
} from '../../tasks/ports/task-formula-values.port.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Шаг «Уведомить» (#634): `workflow.step_notice` пишет журнал уведомлений —
 * по строке каждому получателю, кроме нажавшего (self-notify исключён, как у
 * уведомлений задач). Источник строки — запись шага (`task`/`letter`): клик в
 * колокольчике ведёт в карточку, превью — текст шага. Журнал +
 * notification.dispatch_requested в одной транзакции (канон
 * message-sent.handler); дедуп повторной доставки — (event_id, user_id).
 */
@Injectable()
export class WorkflowStepNoticeHandler {
  static readonly eventType = WORKFLOW_EVENTS.STEP_NOTICE;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly logger: PinoLogger,
    private readonly notifications: NotificationsService,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly roles?: RoleMembershipReader,
    @Optional() @Inject(TASK_FORMULA_VALUES) private readonly tasks?: TaskFormulaValues,
    @Optional()
    @Inject(LETTER_VISIBILITY_READER)
    private readonly letters?: LetterVisibilityReader,
    @Optional()
    @Inject(PROJECT_READER)
    private readonly projects?: ProjectReader,
  ) {
    this.logger.setContext(WorkflowStepNoticeHandler.name);
  }

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const parsed = workflowStepNoticePayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger.warn(
        { eventId: event.id, err: parsed.error },
        'notifications: payload шага «Уведомить» не разобрался — уведомления не пишем',
      );
      return;
    }
    const payload = parsed.data;
    // Сам себе шаг не уведомляет (канон taskNotices): нажавший мог попасть в
    // получатели через источник людей (поле «Сотрудник», роль записи).
    const candidates = [...new Set(payload.recipientIds)].filter((id) => id !== event.actorId);
    if (candidates.length === 0) return;
    // SEC-11: конфиденциальные письма/задачи, секретные проекты и ограниченные
    // типы не должны утекать получателям без права просмотра самой записи.
    const recipientIds = await this.filterVisibleRecipients(
      payload.recordKind,
      payload.recordId,
      candidates,
    );
    if (recipientIds.length === 0) return;

    const actorRef =
      event.actorId && typeof this.notifications.actorRef === 'function'
        ? await this.notifications.actorRef(event.actorId)
        : null;

    const masked =
      typeof this.notifications.shouldMask === 'function'
        ? await this.notifications.shouldMask({
            source_type: payload.recordKind,
            source_id: payload.recordId,
            conversation_id: null,
          })
        : false;

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        recipientIds.map((userId) => ({
          id: randomUUID(),
          user_id: userId,
          priority: KIND_PRIORITY['step_notice'],
          kind: 'step_notice',
          source_type: payload.recordKind,
          source_id: payload.recordId,
          source_seq: 0n,
          actor_id: event.actorId,
          preview: payload.text,
          urgent_text: null,
          conversation_id: null,
          conversation_title: null,
          message_id: null,
          thread_root_id: null,
          event_id: event.id,
        })),
        tx,
      );
      if (created.length === 0) return;
      // Режим «Не беспокоить», пауза фокуса и матрица категорий (#1142, #2021):
      // проверяем пачкой в текущей транзакции `tx`, без N+1 и без второго соединения из пула.
      const deliverFlags =
        typeof this.notifications.shouldDeliverBatch === 'function'
          ? await this.notifications.shouldDeliverBatch(
              created.map((row) => ({
                userId: row.user_id,
                priority: row.priority,
                kind: row.kind,
                sourceType: row.source_type,
              })),
              undefined,
              tx,
            )
          : await Promise.all(
              created.map((row) =>
                this.notifications.shouldDeliver(
                  row.user_id,
                  row.priority,
                  undefined,
                  { kind: row.kind, sourceType: row.source_type },
                  tx,
                ),
              ),
            );
      for (let i = 0; i < created.length; i += 1) {
        const row = created[i]!;
        const silent = !deliverFlags[i];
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
              sourceType: payload.recordKind,
              conversationId: null,
              conversationTitle: null,
              messageId: null,
              threadRootId: null,
              preview: row.preview,
              actorName: actorRef?.displayName ?? null,
              ...(event.actorId ? { actorId: event.actorId } : {}),
              ...(actorRef?.avatarUrl ? { actorAvatarUrl: actorRef.avatarUrl } : {}),
              silent,
              ...(masked ? { masked: true } : {}),
            },
            attempt: 0,
            seq: Number(row.seq),
          },
          { actorId: event.actorId, aggregateType: 'notification', aggregateId: row.id },
        );
      }
    });
  }

  /**
   * Отфильтровывает получателей, у которых нет права просмотра записи (SEC-11),
   * чтобы шаг «Уведомить» не раскрывал текст и ID конфиденциальных писем/задач.
   */
  private async filterVisibleRecipients(
    recordKind: 'task' | 'letter' | 'project',
    recordId: string,
    candidates: readonly string[],
  ): Promise<string[]> {
    // Fail-closed: при отсутствии порта ролей или ридера сущности уведомления не рассылаются.
    if (!this.roles) return [];
    const checkTask = recordKind === 'task' && this.tasks?.visibleTaskIds;
    const checkLetter = recordKind === 'letter' && this.letters?.visibleLetterIds;
    const checkProject = recordKind === 'project' && this.projects?.refsFor;
    if (!checkTask && !checkLetter && !checkProject) return [];

    const allowed: string[] = [];
    for (const userId of candidates) {
      const permissions = await this.roles.effectivePermissions(userId);
      const actor = { id: userId, permissions };
      if (recordKind === 'task' && this.tasks?.visibleTaskIds) {
        const visible = await this.tasks.visibleTaskIds([recordId], actor);
        if (visible.has(recordId)) allowed.push(userId);
      } else if (recordKind === 'letter' && this.letters?.visibleLetterIds) {
        const visible = await this.letters.visibleLetterIds([recordId], actor);
        if (visible.has(recordId)) allowed.push(userId);
      } else if (recordKind === 'project' && this.projects?.refsFor) {
        const refs = await this.projects.refsFor(actor, [recordId]);
        if (refs.some((ref) => ref.id === recordId)) allowed.push(userId);
      }
    }
    return allowed;
  }
}
