import {
  ABSENCE_EVENTS,
  ErrorCode,
  canAddAbsence,
  canCreateConfirmedAbsence,
  classifyAbsenceUrgency,
  type AbsenceSettings,
  type AbsenceUrgencyInfo,
  type CreateAbsenceBody,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { UserProfileReader } from '../../core/ports/user-profile.port.js';
import { companyDate } from '../../core/time/company-time.js';
import type { AbsenceAccessService, AbsenceScope } from './absence-access.service.js';
import {
  assertPeriodAndTime,
  employeeInvalid,
  typeNotAllowed,
} from './absence-mutations.helper.js';
import type { AbsencePatch, AbsenceRecord, AbsenceWriteData } from './absences.repository.js';

/** Проверяет права на новый тип/статус и корректность итогового периода при обновлении. */
export function validateAbsencePatch(
  scope: AbsenceScope,
  current: AbsenceRecord,
  patch: AbsencePatch,
): AbsenceRecord {
  const next = { ...current, ...patch };
  if (patch.type && !canAddAbsence(scope, current.userId, next.type)) {
    throw typeNotAllowed(next.type);
  }
  if (patch.status === 'confirmed' && !canCreateConfirmedAbsence(scope, current.userId)) {
    throw new DomainException(
      ErrorCode.ABSENCE_APPROVAL_REQUIRED,
      'Approval permission required to confirm absence',
    );
  }
  assertPeriodAndTime(next);
  return next;
}

/** Эмитит производные кадровые события (`approved` / `requested*`) после `update`. */
export async function emitAbsenceUpdateEffects(
  deps: { access: AbsenceAccessService; eventBus: EventBus },
  tx: TransactionClient,
  updated: AbsenceRecord,
  actorId: string,
  effects: { emitApproved: boolean; requestedUrgent: boolean | null },
): Promise<void> {
  if (effects.emitApproved) {
    await deps.eventBus.emit(
      tx,
      ABSENCE_EVENTS.APPROVED,
      {
        absenceId: updated.id,
        userId: updated.userId,
        type: updated.type,
        startDate: updated.startDate,
        endDate: updated.endDate,
      },
      { actorId, aggregateType: 'absence', aggregateId: updated.id },
    );
  }
  if (effects.requestedUrgent !== null) {
    await emitAbsenceRequestedIfRecipients(deps, tx, updated, actorId, effects.requestedUrgent);
  }
}

/** Проверяет, что сотрудник (при создании) и заместитель активны и это разные люди. */
export async function assertActiveAbsenceEmployees(
  profiles: UserProfileReader,
  userId: string,
  substituteId: string | null,
  checkUser: boolean,
): Promise<void> {
  if (substituteId === userId) throw employeeInvalid('substituteId', 'same_as_user');
  const ids = [...(checkUser ? [userId] : []), ...(substituteId ? [substituteId] : [])];
  if (ids.length === 0) return;
  const active = new Set(await profiles.filterActiveUserIds(ids));
  if (checkUser && !active.has(userId)) throw employeeInvalid('userId', 'inactive');
  if (substituteId && !active.has(substituteId)) {
    throw employeeInvalid('substituteId', 'inactive');
  }
}

/** Отправляет внутреннее кадровое событие `requested`/`requested_urgent`, если есть получатели. */
export async function emitAbsenceRequestedIfRecipients(
  deps: { access: AbsenceAccessService; eventBus: EventBus },
  tx: TransactionClient,
  record: AbsenceRecord,
  actorId: string,
  isUrgent: boolean,
): Promise<void> {
  const recipientIds = await deps.access.resolveApproverRecipients(record.userId, actorId, tx);
  if (recipientIds.length === 0) return;
  await deps.eventBus.emit(
    tx,
    isUrgent ? ABSENCE_EVENTS.REQUESTED_URGENT : ABSENCE_EVENTS.REQUESTED,
    {
      absenceId: record.id,
      userId: record.userId,
      type: record.type,
      startDate: record.startDate,
      endDate: record.endDate,
      recipientIds,
    },
    { actorId, aggregateType: 'absence', aggregateId: record.id },
  );
}

/**
 * Сбор полей решения, прочтения и меток напоминаний при создании отсутствия (#1485).
 */
export function buildCreateAbsenceState(
  dto: CreateAbsenceBody,
  status: 'planned' | 'confirmed',
  actorId: string,
  now: Date,
  settings: Pick<AbsenceSettings, 'rules'>,
): { writeExtra: Partial<AbsenceWriteData>; urgency: AbsenceUrgencyInfo | null } {
  if (status === 'confirmed') {
    const autoSeen = dto.userId === actorId || dto.type === 'absenteeism';
    return {
      writeExtra: {
        decidedById: actorId,
        decidedAt: now,
        ...(autoSeen ? { employeeSeenAt: now, employeeSeenTier: 'confirmed' as const } : {}),
      },
      urgency: null,
    };
  }
  const urgency = classifyAbsenceUrgency(
    { type: dto.type, startDate: dto.startDate },
    settings,
    companyDate(now),
    now,
  );
  return {
    writeExtra: {
      reminderSentAt: urgency.isUrgent || urgency.inReminderWindow ? now : null,
      dueReminderSentAt: urgency.isUrgent ? now : null,
    },
    urgency,
  };
}

/**
 * Переходы статусов и пересчёт меток срочности/прочтения при редактировании записи (#1485).
 * Смена `startDate` или `type` у `planned` сбрасывает метки напоминаний и прочтения (Ф4 C2).
 */
export function applyAbsenceStatusAndUrgencyPatch(
  fresh: AbsenceRecord,
  next: AbsenceRecord,
  patch: AbsencePatch,
  actorId: string,
  now: Date,
  settings: Pick<AbsenceSettings, 'rules'>,
): { emitApproved: boolean; requestedUrgent: boolean | null } {
  if (fresh.status === 'planned' && next.status === 'confirmed') {
    patch.decidedById = actorId;
    patch.decidedAt = now;
    patch.employeeSeenAt = fresh.userId === actorId ? now : null;
    patch.employeeSeenTier = fresh.userId === actorId ? 'confirmed' : null;
    return { emitApproved: fresh.userId !== actorId, requestedUrgent: null };
  }
  const wasConfirmedToPlanned = fresh.status === 'confirmed' && next.status === 'planned';
  const movedPlanned =
    fresh.status === 'planned' &&
    next.status === 'planned' &&
    (patch.startDate !== undefined || patch.type !== undefined);
  if (!wasConfirmedToPlanned && !movedPlanned) {
    return { emitApproved: false, requestedUrgent: null };
  }

  if (wasConfirmedToPlanned) {
    patch.decidedById = null;
    patch.decidedAt = null;
    patch.decisionComment = null;
  }
  patch.employeeSeenAt = null;
  patch.employeeSeenTier = null;
  patch.reminderSentAt = null;
  patch.dueReminderSentAt = null;
  const urgency = classifyAbsenceUrgency(
    { type: next.type, startDate: next.startDate },
    settings,
    companyDate(now),
    now,
  );
  if (urgency.isUrgent) {
    patch.reminderSentAt = now;
    patch.dueReminderSentAt = now;
    return { emitApproved: false, requestedUrgent: true };
  }
  if (wasConfirmedToPlanned && urgency.inReminderWindow) {
    patch.reminderSentAt = now;
    return { emitApproved: false, requestedUrgent: false };
  }
  return { emitApproved: false, requestedUrgent: null };
}
