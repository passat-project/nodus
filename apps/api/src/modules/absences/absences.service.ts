import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  DEFAULT_ABSENCE_SETTINGS,
  ErrorCode,
  canAddAbsence,
  canCreateConfirmedAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  classifyAbsenceUrgency,
  type Absence,
  type AbsenceEventType,
  type AbsenceSettings,
  type AbsenceUrgencyInfo,
  type AuthUser,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type UpdateAbsenceBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { companyDate } from '../../core/time/company-time.js';
import { AbsenceAccessService, type AbsenceScope } from './absence-access.service.js';
import { AbsenceHistoryRepository } from './absence-history.repository.js';
import {
  assertPeriodAndTime,
  diffAbsencePatch,
  employeeInvalid,
  isUniqueViolation,
  normalizeComment,
  typeNotAllowed,
} from './absence-mutations.helper.js';
import { adjustConfirmedVacations } from './absence-vacation-adjust.helper.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesSettingsService } from './absences-settings.service.js';
import {
  AbsencesRepository,
  type AbsencePatch,
  type AbsenceRecord,
  type AbsenceWriteData,
} from './absences.repository.js';

/**
 * Мутации графика отсутствий (#1097, #1485). Каждая — транзакция + событие outbox
 * (I9); аудит пишет контроллер (`@Audit`). Права и стартовый статус (`confirmed` vs
 * `planned`) определяет сервер (I8).
 */
@Injectable()
export class AbsencesService {
  constructor(
    private readonly absences: AbsencesRepository,
    private readonly history: AbsenceHistoryRepository,
    private readonly queries: AbsencesQueryService,
    private readonly access: AbsenceAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    @Optional() private readonly settingsService?: AbsencesSettingsService,
  ) {}

  /** Создать отсутствие (себе или подчинённому/сотруднику) со сдвигом отпусков или кадровым событием. */
  async create(dto: CreateAbsenceBody, actor: AuthUser): Promise<CreateAbsenceResult> {
    const scope = await this.access.scopeOf(actor);
    if (!canAddAbsence(scope, dto.userId, dto.type)) {
      if (dto.userId !== actor.id && !canManageAbsencesOf(scope, dto.userId)) {
        throw DomainException.forbidden('Cannot manage absences of this employee');
      }
      throw typeNotAllowed(dto.type);
    }
    const canConfirm = canCreateConfirmedAbsence(scope, dto.userId);
    if (dto.status === 'confirmed' && !canConfirm) {
      throw new DomainException(
        ErrorCode.ABSENCE_APPROVAL_REQUIRED,
        'Approval permission required to create confirmed absence',
      );
    }
    const status = dto.status ?? (canConfirm ? 'confirmed' : 'planned');
    const startTime = dto.startTime ?? null;
    const endTime = dto.endTime ?? null;
    assertPeriodAndTime({
      type: dto.type,
      status,
      startDate: dto.startDate,
      endDate: dto.endDate,
      startTime,
      endTime,
    });
    const substituteId = dto.substituteId ?? null;
    await this.assertEmployees(dto.userId, substituteId, true);
    try {
      return await this.txRunner.run(async (tx) => {
        await this.absences.lockUser(tx, dto.userId);
        if (dto.endDate === null) await this.assertNoOpenEnded(dto.userId, null, tx);
        const now = new Date();
        const { writeExtra, urgency } = await this.buildCreateState(dto, status, actor.id, now, tx);
        const created = await this.absences.create(
          {
            userId: dto.userId,
            type: dto.type,
            status,
            startDate: dto.startDate,
            startTime,
            endTime,
            endDate: dto.endDate,
            comment: normalizeComment(dto.comment),
            substituteId,
            createdById: actor.id,
            ...writeExtra,
          },
          tx,
        );
        await this.history.append(
          {
            absenceId: created.id,
            userId: created.userId,
            actorId: actor.id,
            action: 'create',
            after: created,
          },
          tx,
        );
        // Сначала событие создания отсутствия, затем — следствия (сдвиг отпусков или кадровое уведомление).
        await this.emit(tx, ABSENCE_EVENTS.CREATED, created, actor.id);
        const shifted =
          status === 'confirmed'
            ? await adjustConfirmedVacations(
                { absences: this.absences, history: this.history, eventBus: this.eventBus },
                dto.vacationAdjust,
                created,
                scope,
                tx,
              )
            : [];
        if (status === 'planned' && urgency && (urgency.isUrgent || urgency.inReminderWindow)) {
          await this.emitRequestedIfRecipients(tx, created, actor.id, urgency.isUrgent);
        }
        const [absence, ...adjusted] = await this.queries.toDtos([created, ...shifted], scope, tx);
        return { ...absence!, adjusted };
      });
    } catch (error) {
      if (isUniqueViolation(error)) await this.assertNoOpenEnded(dto.userId, null);
      throw error;
    }
  }

  /** Обновить существующую запись (кроме `rejected`) под блокировкой сотрудника. */
  async update(
    id: string,
    dto: UpdateAbsenceBody,
    actor: AuthUser,
    options?: { onNoop?: () => void },
  ): Promise<Absence> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canEditAbsence(scope, before)) throw DomainException.forbidden('Cannot edit this absence');

    const prePatch = diffAbsencePatch(before, dto);
    if (Object.keys(prePatch).length === 0) {
      options?.onNoop?.();
      return this.dtoOf(before, scope);
    }
    this.validatePatch(scope, before, prePatch);
    if (prePatch.substituteId)
      await this.assertEmployees(before.userId, prePatch.substituteId, false);
    try {
      return await this.txRunner.run(async (tx) => {
        await this.absences.lockUser(tx, before.userId);
        // Повторная сверка на свежей записи под локом: исключает TOCTOU-гонки.
        const fresh = await this.absences.findById(id, tx);
        if (!fresh) throw DomainException.notFound('Absence not found');
        if (!canEditAbsence(scope, fresh))
          throw DomainException.forbidden('Cannot edit this absence');
        const patch = diffAbsencePatch(fresh, dto);
        if (Object.keys(patch).length === 0) {
          options?.onNoop?.();
          return this.dtoOf(fresh, scope, tx);
        }
        const next = this.validatePatch(scope, fresh, patch);
        if (patch.substituteId && patch.substituteId !== prePatch.substituteId) {
          await this.assertEmployees(fresh.userId, patch.substituteId, false);
        }
        if (next.endDate === null) await this.assertNoOpenEnded(fresh.userId, id, tx);

        const effects = await this.applyStatusAndUrgencyPatch(fresh, next, patch, actor.id, tx);
        const updated = await this.absences.update(id, patch, tx);
        await this.history.append(
          {
            absenceId: id,
            userId: updated.userId,
            actorId: actor.id,
            action: 'update',
            before: fresh,
            after: updated,
          },
          tx,
        );
        await this.emit(tx, ABSENCE_EVENTS.UPDATED, updated, actor.id);
        if (effects.emitApproved) {
          await this.eventBus.emit(
            tx,
            ABSENCE_EVENTS.APPROVED,
            {
              absenceId: updated.id,
              userId: updated.userId,
              type: updated.type,
              startDate: updated.startDate,
              endDate: updated.endDate,
            },
            { actorId: actor.id, aggregateType: 'absence', aggregateId: updated.id },
          );
        }
        if (effects.requestedUrgent !== null) {
          await this.emitRequestedIfRecipients(tx, updated, actor.id, effects.requestedUrgent);
        }
        return this.dtoOf(updated, scope, tx);
      });
    } catch (error) {
      if (isUniqueViolation(error)) await this.assertNoOpenEnded(before.userId, id);
      throw error;
    }
  }

  /** Удалить отсутствие под блокировкой сотрудника. */
  async remove(id: string, actor: AuthUser): Promise<void> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canEditAbsence(scope, before))
      throw DomainException.forbidden('Cannot delete this absence');
    await this.txRunner.run(async (tx) => {
      await this.absences.lockUser(tx, before.userId);
      const fresh = await this.absences.findById(id, tx);
      if (!fresh) throw DomainException.notFound('Absence not found');
      if (!canEditAbsence(scope, fresh))
        throw DomainException.forbidden('Cannot delete this absence');
      await this.absences.delete(id, tx);
      await this.history.append(
        { absenceId: id, userId: fresh.userId, actorId: actor.id, action: 'delete', before: fresh },
        tx,
      );
      await this.emit(tx, ABSENCE_EVENTS.DELETED, fresh, actor.id);
    });
  }

  /** Проверить права на новый тип/статус и корректность итогового периода при обновлении. */
  private validatePatch(
    scope: AbsenceScope,
    current: AbsenceRecord,
    patch: AbsencePatch,
  ): AbsenceRecord {
    const next = { ...current, ...patch };
    if (patch.type && !canAddAbsence(scope, current.userId, next.type))
      throw typeNotAllowed(next.type);
    if (patch.status === 'confirmed' && !canCreateConfirmedAbsence(scope, current.userId)) {
      throw new DomainException(
        ErrorCode.ABSENCE_APPROVAL_REQUIRED,
        'Approval permission required to confirm absence',
      );
    }
    assertPeriodAndTime(next);
    return next;
  }

  /** Сбор полей решения/напоминаний при создании записи. */
  private async buildCreateState(
    dto: CreateAbsenceBody,
    status: 'planned' | 'confirmed',
    actorId: string,
    now: Date,
    tx: TransactionClient,
  ): Promise<{ writeExtra: Partial<AbsenceWriteData>; urgency: AbsenceUrgencyInfo | null }> {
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
      await this.readSettings(tx),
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

  /** Переходы статусов и пересчёт меток срочности/прочтения при редактировании. */
  private async applyStatusAndUrgencyPatch(
    fresh: AbsenceRecord,
    next: AbsenceRecord,
    patch: AbsencePatch,
    actorId: string,
    tx: TransactionClient,
  ): Promise<{ emitApproved: boolean; requestedUrgent: boolean | null }> {
    const now = new Date();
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
    if (!wasConfirmedToPlanned && !movedPlanned)
      return { emitApproved: false, requestedUrgent: null };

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
      await this.readSettings(tx),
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

  /** Сотрудник (при создании) и заместитель — действующие и разные люди. */
  private async assertEmployees(
    userId: string,
    substituteId: string | null,
    checkUser: boolean,
  ): Promise<void> {
    if (substituteId === userId) throw employeeInvalid('substituteId', 'same_as_user');
    const ids = [...(checkUser ? [userId] : []), ...(substituteId ? [substituteId] : [])];
    if (ids.length === 0) return;
    const active = new Set(await this.profiles.filterActiveUserIds(ids));
    if (checkUser && !active.has(userId)) throw employeeInvalid('userId', 'inactive');
    if (substituteId && !active.has(substituteId))
      throw employeeInvalid('substituteId', 'inactive');
  }

  /** Открытый период у сотрудника один: второй — отказ со ссылкой на первый. */
  private async assertNoOpenEnded(
    userId: string,
    exceptId: string | null,
    tx?: TransactionClient,
  ): Promise<void> {
    const open = await this.absences.findOpenEnded(userId, tx);
    if (open && open.id !== exceptId) {
      throw new DomainException(
        ErrorCode.ABSENCE_OPEN_ENDED_CONFLICT,
        'Employee already has an open-ended absence',
        { absenceId: open.id },
      );
    }
  }

  private async readSettings(tx?: TransactionClient): Promise<Pick<AbsenceSettings, 'rules'>> {
    return this.settingsService ? this.settingsService.get(tx) : DEFAULT_ABSENCE_SETTINGS;
  }

  private async emitRequestedIfRecipients(
    tx: TransactionClient,
    record: AbsenceRecord,
    actorId: string,
    isUrgent: boolean,
  ): Promise<void> {
    const recipientIds = await this.access.resolveApproverRecipients(record.userId, actorId, tx);
    if (recipientIds.length === 0) return;
    await this.eventBus.emit(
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

  private emit(
    tx: TransactionClient,
    type: AbsenceEventType,
    record: AbsenceRecord,
    actorId: string,
  ): Promise<unknown> {
    return this.eventBus.emit(
      tx,
      type,
      { absenceId: record.id, userId: record.userId },
      { actorId, aggregateType: 'absence', aggregateId: record.id },
    );
  }

  private async dtoOf(
    record: AbsenceRecord,
    scope: AbsenceScope,
    tx?: TransactionClient,
  ): Promise<Absence> {
    const [dto] = await this.queries.toDtos([record], scope, tx);
    return dto!;
  }
}
