import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CORRESPONDENCE_EVENTS,
  letterPressReturnedPayloadSchema,
  letterPressStartedPayloadSchema,
  NOTIFICATION_EVENTS,
  Permission,
  ui,
  type DomainEvent,
  type NotificationKind,
} from '@nodus/contracts';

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
import { KIND_PRIORITY } from '../priority-resolver.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';

/**
 * Запись уведомлений маршрута и раундов сбора писем (#463, #464):
 * - канцелярии — когда исходящее перешло на стадию «На регистрацию»;
 * - расписавшему входящего — когда зарегистрирован ответ (`Исх-…`);
 * - автору исходящего — когда исходящее отправлено;
 * - участникам коллективных кнопок (`Ознакомлен`, `Согласовать`, `Подписать`)
 *   при старте раунда и возврате.
 */
@Injectable()
export class LetterNotificationWriter {
  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    @Inject(ROLE_MEMBERSHIP_READER) private readonly membership: RoleMembershipReader,
    private readonly notifications: NotificationsService,
    @Optional()
    @Inject(LETTER_VISIBILITY_READER)
    private readonly letterVisibility?: LetterVisibilityReader,
  ) {}

  /** Записывает уведомления указанным получателям (кроме самого актора события),
   *  перепроверяя актуальную видимость письма (в т.ч. закрытых проектов, #2038). */
  async writeToUsers(
    event: DomainEvent<Record<string, unknown>>,
    userIds: readonly string[],
    notice: { kind: NotificationKind; letterId: string; preview: string; subjectTitle?: string },
  ): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    const rawRecipients = [...new Set(userIds)].filter((id) => id && id !== event.actorId);
    if (rawRecipients.length === 0) return;
    let recipients = rawRecipients;
    if (typeof this.letterVisibility?.visibleViewerIdsForLetter === 'function') {
      const viewers = await Promise.all(
        rawRecipients.map(async (id) => ({
          id,
          permissions:
            typeof this.membership.effectivePermissions === 'function'
              ? await this.membership.effectivePermissions(id, undefined, { fresh: true })
              : [],
        })),
      );
      const visible = await this.letterVisibility.visibleViewerIdsForLetter(
        notice.letterId,
        viewers,
      );
      recipients = rawRecipients.filter((id) => visible.has(id));
      if (recipients.length === 0) return;
    }

    const actorRef =
      event.actorId && typeof this.notifications.actorRef === 'function'
        ? await this.notifications.actorRef(event.actorId)
        : null;

    const masked =
      typeof this.notifications.shouldMask === 'function'
        ? await this.notifications.shouldMask({
            source_type: 'letter',
            source_id: notice.letterId,
            conversation_id: null,
          })
        : false;

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        recipients.map((userId) => ({
          id: randomUUID(),
          user_id: userId,
          priority: KIND_PRIORITY[notice.kind],
          kind: notice.kind,
          source_type: 'letter',
          source_id: notice.letterId,
          source_seq: 0n,
          actor_id: event.actorId,
          preview: notice.preview,
          subject_title: notice.subjectTitle ?? null,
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
                sourceType: 'letter',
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
                  { kind: row.kind, sourceType: 'letter' },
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
              sourceType: 'letter',
              conversationId: null,
              conversationTitle: null,
              messageId: null,
              threadRootId: null,
              preview: row.preview,
              ...(row.subject_title ? { subjectTitle: row.subject_title } : {}),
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

  /** Получатели-регистраторы канцелярии (`correspondence.register`). */
  async registrars(): Promise<string[]> {
    const holders = await this.membership.holdersOf(Permission.CORRESPONDENCE_REGISTER);
    return holders.map((h) => h.id);
  }
}

/** Возвращает тему или рег. номер письма для верхней строки карточки уведомления (#1626). */
function letterSubjectTitle(subject: unknown, regNumber: unknown): string {
  const s = typeof subject === 'string' ? subject.trim() : '';
  const r = typeof regNumber === 'string' ? regNumber.trim() : '';
  return s || r || ui.notifications.defaultLetterTitle;
}

/** Уведомления по событиям исходящего письма и сборов отметок (#464). */
@Injectable()
export class LetterLifecycleNotifyHandler {
  static readonly eventTypes = [
    CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
    CORRESPONDENCE_EVENTS.LETTER_REGISTERED,
    CORRESPONDENCE_EVENTS.LETTER_SENT,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED,
    CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
    CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
  ] as const;

  constructor(private readonly writer: LetterNotificationWriter) {}

  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const letterId = typeof event.payload.letterId === 'string' ? event.payload.letterId : null;
    if (!letterId) return;

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED) {
      if (event.payload.toStageCode === 'on_registration') {
        const registrars = await this.writer.registrars();
        await this.writer.writeToUsers(event, registrars, {
          kind: 'step_notice',
          letterId,
          preview: 'Исходящее письмо поступило на регистрацию',
        });
      }
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_REGISTERED) {
      const resolverId =
        typeof event.payload.replyToResolverId === 'string'
          ? event.payload.replyToResolverId
          : null;
      const replyToId =
        typeof event.payload.replyToLetterId === 'string'
          ? event.payload.replyToLetterId
          : letterId;
      const regNumber = typeof event.payload.regNumber === 'string' ? event.payload.regNumber : '';
      if (resolverId && event.payload.direction === 'outgoing') {
        await this.writer.writeToUsers(event, [resolverId], {
          kind: 'step_notice',
          letterId: replyToId,
          preview: regNumber
            ? `Зарегистрирован ответ: ${regNumber}`
            : 'Зарегистрирован ответ на письмо',
        });
      }
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_SENT) {
      const authorId = typeof event.payload.authorId === 'string' ? event.payload.authorId : null;
      const regNumber = typeof event.payload.regNumber === 'string' ? event.payload.regNumber : '';
      if (authorId) {
        await this.writer.writeToUsers(event, [authorId], {
          kind: 'step_notice',
          letterId,
          preview: regNumber ? `Письмо ${regNumber} отправлено` : 'Исходящее письмо отправлено',
        });
      }
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED) {
      const parsed = letterPressStartedPayloadSchema.safeParse(event.payload);
      if (!parsed.success || parsed.data.broadcast) return;
      await this.writer.writeToUsers(event, parsed.data.participantIds, {
        kind: 'action.press',
        letterId: parsed.data.letterId,
        subjectTitle: letterSubjectTitle(parsed.data.subject, parsed.data.regNumber),
        preview: `Требуется ваше действие: «${parsed.data.transitionName}»`,
      });
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED) {
      const parsed = letterPressReturnedPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return;
      await this.writer.writeToUsers(event, parsed.data.userIds, {
        kind: 'task.press_returned',
        letterId: parsed.data.letterId,
        subjectTitle: letterSubjectTitle(parsed.data.subject, parsed.data.regNumber),
        preview: 'Отметка по письму возвращена на доработку',
      });
      return;
    }

    // BIZ-07: уведомляем расписавшего/ответственного о том, что кворум сбора собран,
    // но переход письма заблокирован условиями проверки.
    if (event.type === CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED) {
      const audience = Array.isArray(event.payload.audience)
        ? event.payload.audience.filter((id): id is string => typeof id === 'string')
        : [];
      const transitionName =
        typeof event.payload.transitionName === 'string' ? event.payload.transitionName : '';
      const reasons = Array.isArray(event.payload.reasons)
        ? event.payload.reasons.filter((r): r is string => typeof r === 'string')
        : [];
      const suffix = reasons.length > 0 ? `: ${reasons[0]}` : '';
      await this.writer.writeToUsers(event, audience, {
        kind: 'step_notice',
        letterId,
        subjectTitle: letterSubjectTitle(event.payload.subject, event.payload.regNumber),
        preview: transitionName
          ? `Переход «${transitionName}» требует вашего подтверждения${suffix}`
          : `Переход по письму заблокирован после сбора отметок${suffix}`,
      });
      return;
    }

    if (event.type === CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED) {
      // Ручное добавление наблюдателем или в обсуждение (#440); производные роли
      // (`task`, `round`) и самоприсоединение (`actorId` фильтруется в writeToUsers) молчат.
      const role = event.payload.role;
      if (role !== 'observer' && role !== 'participant') return;
      const added = Array.isArray(event.payload.added)
        ? event.payload.added.filter((id): id is string => typeof id === 'string')
        : [];
      if (added.length === 0) return;
      await this.writer.writeToUsers(event, added, {
        kind: 'letter.observer_added',
        letterId,
        subjectTitle: letterSubjectTitle(event.payload.subject, event.payload.regNumber),
        preview: ui.notifications.reasonByKind['letter.observer_added'],
      });
    }
  }
}
