import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  absenceDecisionPayloadSchema,
  absenceReminderPayloadSchema,
  absenceRequestedPayloadSchema,
  ui,
  type AbsenceType,
  type DomainEvent,
  type NotificationKind,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { NotificationsRepository } from '../notifications.repository.js';
import { NotificationsService } from '../notifications.service.js';
import { KIND_PRIORITY } from '../priority-resolver.js';
import { dispatchCreatedNotifications, resolveBatchMasked } from './dispatch-batch.helper.js';

/** Типы уведомлений модуля уведомлений, относящиеся к согласованию отсутствий. */
type AbsenceNotificationKind = Extract<
  NotificationKind,
  | 'absence.requested'
  | 'absence.requested_urgent'
  | 'absence.approved'
  | 'absence.rejected'
  | 'absence.reminder_hr'
  | 'absence.reminder_urgent'
  | 'absence.reminder_employee'
>;

/** Подготовленная запись уведомления об отсутствии для одного получателя. */
interface AbsenceNotice {
  userId: string;
  kind: AbsenceNotificationKind;
  subjectTitle: string;
  preview: string;
}

const PREVIEW_MAX = 200;

/** Форматирует дату `YYYY-MM-DD` в русский вид `DD.MM.YYYY` и период `DD.MM.YYYY – DD.MM.YYYY`. */
function formatPeriodRu(startDate: string, endDate: string | null): string {
  const fmt = (iso: string): string => {
    const [y, m, d] = iso.split('-');
    return y && m && d ? `${d}.${m}.${y}` : iso;
  };
  const start = fmt(startDate);
  return !endDate || endDate === startDate ? start : `${start} – ${fmt(endDate)}`;
}

/** Удаляет дубли по `userId`, чтобы не нарушать `@@unique([eventId, userId])`. */
function deduplicateNotices(notices: readonly AbsenceNotice[]): AbsenceNotice[] {
  const unique = new Map<string, AbsenceNotice>();
  for (const n of notices) {
    if (n.userId && !unique.has(n.userId)) unique.set(n.userId, n);
  }
  return [...unique.values()];
}

/**
 * Обработчик доменных событий заявок и напоминаний об отсутствиях (#1485):
 * переводит `absence.requested`, `absence.requested_urgent`, `absence.approved`,
 * `absence.rejected` и `absence.reminder` в журнал `notifications` и outbox.
 */
@Injectable()
export class AbsenceNotificationsHandler {
  static readonly eventTypes = [
    ABSENCE_EVENTS.REQUESTED,
    ABSENCE_EVENTS.REQUESTED_URGENT,
    ABSENCE_EVENTS.APPROVED,
    ABSENCE_EVENTS.REJECTED,
    ABSENCE_EVENTS.REMINDER,
    ABSENCE_EVENTS.DELETED,
  ] as const;

  constructor(
    private readonly repo: NotificationsRepository,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly featureFlags: FeatureFlagService,
    private readonly notifications: NotificationsService,
    @Optional() @Inject(USER_PROFILE_READER) private readonly userProfiles?: UserProfileReader,
    @Optional() private readonly logger?: PinoLogger,
  ) {
    this.logger?.setContext(AbsenceNotificationsHandler.name);
  }

  /** Обрабатывает событие отсутствия и сохраняет уведомления получателям в одной транзакции. */
  async handle(event: DomainEvent<Record<string, unknown>>): Promise<void> {
    if (!(await this.featureFlags.isEnabled('notifications'))) return;
    if (event.type === ABSENCE_EVENTS.DELETED) {
      // Чистим все уведомления по удалённому отсутствию, чтобы не оставлять висячие ссылки (#1485).
      const absenceId =
        typeof event.payload.absenceId === 'string' ? event.payload.absenceId : null;
      if (absenceId) await this.notifications.purgeBySource('absence', absenceId);
      return;
    }
    const prepared = await this.prepareNotices(event);
    if (!prepared || prepared.notices.length === 0) return;

    const { absenceId, actorId, notices } = prepared;
    const masked = await resolveBatchMasked(this.notifications, {
      sourceType: 'absence',
      sourceId: absenceId,
    });
    await this.txRunner.run(async (tx) => {
      const created = await this.repo.createFromEvent(
        notices.map((notice) => ({
          id: randomUUID(),
          user_id: notice.userId,
          priority: KIND_PRIORITY[notice.kind],
          kind: notice.kind,
          source_type: 'absence',
          source_id: absenceId,
          source_seq: 0n,
          actor_id: actorId,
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
        actorId,
        actorName: null,
        sourceType: 'absence',
        masked,
        aggregateId: absenceId,
      });
    });
  }

  /** Парсит payload события и строит дедуплицированный список уведомлений по получателям. */
  private async prepareNotices(
    event: DomainEvent<Record<string, unknown>>,
  ): Promise<{ absenceId: string; actorId: string | null; notices: AbsenceNotice[] } | null> {
    const actorId = event.actorId ?? null;
    if (event.type === ABSENCE_EVENTS.REQUESTED || event.type === ABSENCE_EVENTS.REQUESTED_URGENT) {
      const parsed = absenceRequestedPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return this.invalid(event, parsed.error);
      const p = parsed.data;
      const recipients = p.recipientIds.filter((uid) => uid && uid !== actorId);
      if (recipients.length === 0) return null;
      const name = await this.resolveEmployeeName(p.userId);
      const urgent = event.type === ABSENCE_EVENTS.REQUESTED_URGENT;
      const kind: AbsenceNotificationKind = urgent
        ? 'absence.requested_urgent'
        : 'absence.requested';
      const subjectTitle =
        `${name}: ${this.typeLabel(p.type)}, ${formatPeriodRu(p.startDate, p.endDate)}`.slice(
          0,
          PREVIEW_MAX,
        );
      const preview = ui.notifications.reasonByKind[kind];
      return {
        absenceId: p.absenceId,
        actorId,
        notices: deduplicateNotices(
          recipients.map((userId) => ({ userId, kind, subjectTitle, preview })),
        ),
      };
    }

    if (event.type === ABSENCE_EVENTS.APPROVED || event.type === ABSENCE_EVENTS.REJECTED) {
      const parsed = absenceDecisionPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return this.invalid(event, parsed.error);
      const p = parsed.data;
      if (!p.userId || p.userId === actorId) return null;
      const rejected = event.type === ABSENCE_EVENTS.REJECTED;
      const kind: AbsenceNotificationKind = rejected ? 'absence.rejected' : 'absence.approved';
      const subjectTitle =
        `${this.typeLabel(p.type)}, ${formatPeriodRu(p.startDate, p.endDate)}`.slice(
          0,
          PREVIEW_MAX,
        );
      const comment = p.decisionComment?.trim();
      const preview = (
        rejected
          ? comment
            ? `${ui.notifications.reasonByKind[kind]}: ${comment}`
            : ui.notifications.reasonByKind[kind]
          : ui.notifications.reasonByKind[kind]
      ).slice(0, PREVIEW_MAX);
      return {
        absenceId: p.absenceId,
        actorId,
        notices: [{ userId: p.userId, kind, subjectTitle, preview }],
      };
    }

    if (event.type === ABSENCE_EVENTS.REMINDER) {
      const parsed = absenceReminderPayloadSchema.safeParse(event.payload);
      if (!parsed.success) return this.invalid(event, parsed.error);
      const p = parsed.data;
      const hrIds = p.recipientIds.filter((uid) => uid && uid !== p.userId);
      if (hrIds.length === 0 && !p.notifyEmployee) return null;
      const period = formatPeriodRu(p.startDate, p.endDate);
      const label = this.typeLabel(p.type);
      const notices: AbsenceNotice[] = [];
      if (hrIds.length > 0) {
        const name = await this.resolveEmployeeName(p.userId);
        const hrKind: AbsenceNotificationKind =
          p.urgency === 'urgent' ? 'absence.reminder_urgent' : 'absence.reminder_hr';
        const hrSubject = `${name}: ${label}, ${period}`.slice(0, PREVIEW_MAX);
        const hrPreview = ui.notifications.reasonByKind[hrKind];
        for (const userId of hrIds) {
          notices.push({ userId, kind: hrKind, subjectTitle: hrSubject, preview: hrPreview });
        }
      }
      if (p.notifyEmployee && p.userId) {
        notices.push({
          userId: p.userId,
          kind: 'absence.reminder_employee',
          subjectTitle: `${label}, ${period}`.slice(0, PREVIEW_MAX),
          preview: ui.notifications.reasonByKind['absence.reminder_employee'],
        });
      }
      return { absenceId: p.absenceId, actorId: null, notices: deduplicateNotices(notices) };
    }
    return null;
  }

  /** Возвращает русскую подпись причины отсутствия. */
  private typeLabel(type: AbsenceType): string {
    return ui.absences.types[type] ?? ui.absences.types.other;
  }

  /** Возвращает отображаемое имя сотрудника через read-порт профилей или фолбэк. */
  private async resolveEmployeeName(userId: string): Promise<string> {
    if (!this.userProfiles) return 'Сотрудник';
    const refs = await this.userProfiles.findRefs([userId]);
    return refs[0]?.displayName?.trim() || 'Сотрудник';
  }

  /** Логирует ошибку разбора payload доменного события отсутствия и возвращает `null`. */
  private invalid(event: DomainEvent<Record<string, unknown>>, err: unknown): null {
    this.logger?.warn(
      { eventId: event.id, type: event.type, err },
      'notifications: некорректный payload события absence.* — уведомления не пишем',
    );
    return null;
  }
}
