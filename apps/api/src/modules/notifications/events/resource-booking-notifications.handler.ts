import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  Permission,
  RESOURCE_EVENTS,
  resourceBookingEventPayloadSchema,
  resourceReturnDuePayloadSchema,
  ui,
  type DomainEvent,
  type ResourceBookingEventPayload,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  ROLE_MEMBERSHIP_READER,
  type RoleMembershipReader,
} from '../../../core/ports/role-membership.port.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

/** Типы уведомлений модуля уведомлений, относящиеся к бронированию ресурсов. */
type ResourceBookingNotificationKind =
  | 'resource.booking_assigned_owner'
  | 'resource.booking_approval_requested'
  | 'resource.booking_decision'
  | 'resource.booking_cancelled_by_other'
  | 'resource.booking_return_due';

/** Сформированная запись уведомления для конкретного получателя. */
interface ResourceBookingNotice {
  userId: string;
  kind: ResourceBookingNotificationKind;
  subjectTitle: string;
  preview: string;
}

/** Максимальная длина текста превью уведомления о бронировании. */
const PREVIEW_MAX = 200;

/** Возвращает уникальные непустые идентификаторы пользователей с сохранением порядка. */
function nonEmptyUnique(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/** Склоняет слово «повторение» для подписи серийного бронирования. */
function formatOccurrencesCount(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} повторений`;
  if (mod10 === 1) return `${count} повторение`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} повторения`;
  return `${count} повторений`;
}

/** Собирает заголовок бронирования («Ресурс · Тема») с учётом `hideDetails`. */
function buildSubjectTitle(payload: ResourceBookingEventPayload): string {
  const parts: string[] = [payload.resourceName];
  if (!payload.hideDetails && payload.title?.trim()) {
    parts.push(payload.title.trim());
  }
  return parts.join(' · ').slice(0, PREVIEW_MAX);
}

/** Собирает причину события бронирования для нижней строки карточки (#1626). */
function buildReasonPreview(payload: ResourceBookingEventPayload, suffix?: string): string {
  const parts: string[] = [];
  if (suffix?.trim()) {
    parts.push(suffix.trim());
  }
  if (payload.occurrencesCount && payload.occurrencesCount > 1) {
    parts.push(formatOccurrencesCount(payload.occurrencesCount));
  }
  return parts.join(' · ').slice(0, PREVIEW_MAX);
}

/**
 * Обработчик доменных событий бронирований ресурсов (#470, Р8):
 * подписывается на `resource.booking_*`, переводит их в журнал `notifications`
 * без cross-module импортов `CalendarPortsModule` (I3) и отправляет в outbox
 * через общий диспетчер `dispatchCreatedNotifications`.
 */
@Injectable()
export class ResourceBookingNotificationsHandler {
  static readonly eventTypes = [
    RESOURCE_EVENTS.BOOKING_CREATED,
    RESOURCE_EVENTS.BOOKING_UPDATED,
    RESOURCE_EVENTS.BOOKING_STATUS_CHANGED,
    RESOURCE_EVENTS.BOOKING_CANCELLED,
    RESOURCE_EVENTS.BOOKING_RETURN_DUE,
  ] as const;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly notifications: NotificationsService,
    @Optional() @Inject(ROLE_MEMBERSHIP_READER) private readonly membership?: RoleMembershipReader,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(ResourceBookingNotificationsHandler.name);
  }

  /** Обрабатывает событие бронирования и пишет уведомления получателям в одной транзакции. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    if (event.type === RESOURCE_EVENTS.BOOKING_RETURN_DUE) {
      await this.handleReturnDue(event);
      return;
    }
    const parsed = resourceBookingEventPayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger?.warn(
        { eventId: event.id, type: event.type, err: parsed.error },
        'notifications: некорректный payload события resource.booking_* — уведомления не пишем',
      );
      return;
    }

    const payload = parsed.data;
    const notices = await this.buildNotices(event.type, payload, event.actorId ?? null);
    if (notices.length === 0) return;
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'resource_booking',
      sourceId: payload.bookingId,
    });

    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        notices.map((notice) => ({
          id: randomUUID(),
          user_id: notice.userId,
          priority: KIND_PRIORITY[notice.kind],
          kind: notice.kind,
          source_type: 'resource_booking',
          source_id: payload.bookingId,
          source_seq: 0n,
          actor_id: event.actorId ?? null,
          preview: notice.preview,
          subject_title: notice.subjectTitle,
          urgent_text: null,
          conversation_id: null,
          conversation_title: null,
          message_id: null,
          thread_root_id: null,
          event_id: event.id,
        })),
        tx,
      );
      await dispatchCreatedNotifications({
        tx,
        created,
        service: this.notifications,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId: event.actorId ?? null,
        actorName: null,
        sourceType: 'resource_booking',
        masked,
        aggregateId: payload.bookingId,
      });
    });
  }

  /** Доставляет держателю брони напоминание о скором сроке возврата (`resource.booking_return_due`). */
  private async handleReturnDue(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    const parsed = resourceReturnDuePayloadSchema.safeParse(event.payload);
    if (!parsed.success) {
      this.logger?.warn(
        { eventId: event.id, err: parsed.error },
        'notifications: некорректный payload resource.booking_return_due',
      );
      return;
    }
    const payload = parsed.data;
    const subjectTitle = payload.resourceName.slice(0, PREVIEW_MAX);
    const preview = ui.notifications.reasonByKind['resource.booking_return_due'];
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'resource_booking',
      sourceId: payload.bookingId,
    });
    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        [
          {
            id: randomUUID(),
            user_id: payload.holderUserId,
            priority: KIND_PRIORITY['resource.booking_return_due'],
            kind: 'resource.booking_return_due',
            source_type: 'resource_booking',
            source_id: payload.bookingId,
            source_seq: 0n,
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
      await dispatchCreatedNotifications({
        tx,
        created,
        service: this.notifications,
        repo: this.repo,
        eventBus: this.eventBus,
        actorId: null,
        actorName: null,
        sourceType: 'resource_booking',
        masked,
        aggregateId: payload.bookingId,
      });
    });
  }

  /** Вычисляет дедуплицированный список уведомлений по правилам маршрутизации Р8. */
  private async buildNotices(
    eventType: string,
    payload: ResourceBookingEventPayload,
    actorId: string | null,
  ): Promise<ResourceBookingNotice[]> {
    const out = new Map<string, ResourceBookingNotice>();
    const subjectTitle = buildSubjectTitle(payload);
    /** Добавляет адресата, исключая инициатора события и дубли по `userId`. */
    const addNotice = (
      userId: string | null | undefined,
      kind: ResourceBookingNotificationKind,
      preview: string,
    ): void => {
      if (!userId || userId === actorId || out.has(userId)) return;
      out.set(userId, { userId, kind, subjectTitle, preview });
    };

    const ownerIds = nonEmptyUnique([payload.resourceOwnerId, payload.linkedResourceOwnerId]);

    if (eventType === RESOURCE_EVENTS.BOOKING_CREATED) {
      if (payload.status === 'pending' || payload.approvalRequested) {
        const approvalRecipients = await this.resolveApprovalRecipients(ownerIds, payload);
        const approvalPreview =
          buildReasonPreview(payload, 'Запрос на согласование') ||
          ui.notifications.reasonByKind['resource.booking_approval_requested'];
        for (const userId of approvalRecipients) {
          addNotice(userId, 'resource.booking_approval_requested', approvalPreview);
        }
      }

      const assignedPreview =
        buildReasonPreview(payload, 'Забронировано') ||
        ui.notifications.reasonByKind['resource.booking_assigned_owner'];
      for (const ownerId of ownerIds) {
        addNotice(ownerId, 'resource.booking_assigned_owner', assignedPreview);
      }
      if (payload.createdById !== payload.holderUserId) {
        addNotice(payload.holderUserId, 'resource.booking_assigned_owner', assignedPreview);
      }
      return [...out.values()];
    }

    if (eventType === RESOURCE_EVENTS.BOOKING_UPDATED) {
      if (payload.approvalRequested) {
        const approvalRecipients = await this.resolveApprovalRecipients(ownerIds, payload);
        const approvalPreview =
          buildReasonPreview(payload, 'Запрос на согласование') ||
          ui.notifications.reasonByKind['resource.booking_approval_requested'];
        for (const userId of approvalRecipients) {
          addNotice(userId, 'resource.booking_approval_requested', approvalPreview);
        }
      }
      const updatedPreview = buildReasonPreview(payload, 'Бронирование изменено');
      for (const ownerId of ownerIds) {
        addNotice(ownerId, 'resource.booking_assigned_owner', updatedPreview);
      }
      if (payload.removedLinkedResourceOwnerIds?.length) {
        const detachedPreview = buildReasonPreview(payload, 'Связанный ресурс снят с бронирования');
        for (const removedOwnerId of nonEmptyUnique(payload.removedLinkedResourceOwnerIds)) {
          addNotice(removedOwnerId, 'resource.booking_assigned_owner', detachedPreview);
        }
      }
      return [...out.values()];
    }

    if (eventType === RESOURCE_EVENTS.BOOKING_STATUS_CHANGED) {
      if (payload.toStatus === 'confirmed' || payload.toStatus === 'rejected') {
        const decisionText = payload.toStatus === 'confirmed' ? 'Подтверждено' : 'Отклонено';
        const reasonText = payload.reason?.trim() ? `: ${payload.reason.trim()}` : '';
        const decisionPreview = buildReasonPreview(payload, `${decisionText}${reasonText}`);
        addNotice(payload.holderUserId, 'resource.booking_decision', decisionPreview);
      }
      return [...out.values()];
    }

    if (eventType === RESOURCE_EVENTS.BOOKING_CANCELLED) {
      const reasonText = payload.reason?.trim() ? `: ${payload.reason.trim()}` : '';
      const cancelledPreview = buildReasonPreview(payload, `Бронирование отменено${reasonText}`);
      if (payload.cancelledById && payload.cancelledById !== payload.holderUserId) {
        addNotice(payload.holderUserId, 'resource.booking_cancelled_by_other', cancelledPreview);
      }
      for (const ownerId of ownerIds) {
        addNotice(ownerId, 'resource.booking_assigned_owner', cancelledPreview);
      }
      return [...out.values()];
    }

    return [];
  }

  /**
   * Определяет адресатов согласования: при наличии точного списка `approvalManagerUserIds`
   * от модуля `calendar` использует именно его (иначе fallback на держателей `calendar.manage_all`);
   * если поле не передано (легаси-событие), берёт ответственных ресурса → держателей `calendar.manage_all`.
   */
  private async resolveApprovalRecipients(
    ownerIds: readonly string[],
    payload: ResourceBookingEventPayload,
  ): Promise<string[]> {
    if (payload.approvalManagerUserIds !== undefined) {
      const explicit = nonEmptyUnique(payload.approvalManagerUserIds);
      if (explicit.length > 0) return explicit;
    } else if (ownerIds.length > 0) {
      return [...ownerIds];
    }
    if (!this.membership) return [];
    const holders = await this.membership.holdersOf(Permission.CALENDAR_MANAGE_ALL);
    return nonEmptyUnique(holders.map((holder) => holder.id));
  }
}
