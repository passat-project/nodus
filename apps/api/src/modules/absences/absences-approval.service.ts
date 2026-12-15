import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  ErrorCode,
  canApproveAbsence,
  type Absence,
  type ApproveAbsenceBody,
  type ApproveAbsenceResult,
  type AuthUser,
  type RejectAbsenceBody,
} from '@nodus/contracts';

import {
  TransactionRunner,
  type TransactionClient,
} from '../../core/database/transaction-runner.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { EventBus } from '../../core/events/event-bus.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { AbsenceAccessService, type AbsenceScope } from './absence-access.service.js';
import { AbsenceHistoryRepository } from './absence-history.repository.js';
import { employeeInvalid, periodInvalid } from './absence-mutations.helper.js';
import { adjustConfirmedVacations } from './absence-vacation-adjust.helper.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesRepository, type AbsenceRecord } from './absences.repository.js';

/**
 * Согласование и отклонение заявок на отсутствие (#1485):
 * перевод `planned -> confirmed` (со сдвигом пересекающегося отпуска по ст. 171 ТК РБ)
 * и `planned -> rejected` с обязательной причиной отказа, сериализацией по сотруднику,
 * записью в журнал и событиями outbox (I8, I9).
 */
@Injectable()
export class AbsencesApprovalService {
  constructor(
    private readonly absences: AbsencesRepository,
    private readonly history: AbsenceHistoryRepository,
    private readonly queries: AbsencesQueryService,
    private readonly access: AbsenceAccessService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    @Optional() @Inject(USER_PROFILE_READER) private readonly profiles?: UserProfileReader,
  ) {}

  /** Одобрить заявку (`planned -> confirmed`) с опциональным сдвигом отпусков по ст. 171 ТК РБ. */
  async approve(
    id: string,
    dto: ApproveAbsenceBody,
    actor: AuthUser,
  ): Promise<ApproveAbsenceResult> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canApproveAbsence(scope, before.userId)) {
      throw DomainException.forbidden('Cannot approve this absence');
    }

    return this.txRunner.run(async (tx) => {
      const fresh = await this.lockAndAssertPending(id, before.userId, scope, tx);
      // Заявку уволенного сотрудника нельзя оформить (отклонить/удалить зависшую можно, SEC #1485).
      if (this.profiles) {
        const active = await this.profiles.filterActiveUserIds([fresh.userId], tx);
        if (!active.includes(fresh.userId)) {
          throw employeeInvalid('userId', 'inactive');
        }
      }
      if (dto.vacationAdjust === 'extend' && fresh.endDate === null) {
        throw periodInvalid('open_end_not_allowed');
      }
      const now = new Date();
      const updated = await this.absences.update(
        id,
        {
          status: 'confirmed',
          decidedById: actor.id,
          decidedAt: now,
          decisionComment: null,
          employeeSeenAt: fresh.userId === actor.id ? now : null,
          employeeSeenTier: fresh.userId === actor.id ? 'confirmed' : null,
        },
        tx,
      );
      await this.history.append(
        {
          absenceId: id,
          userId: updated.userId,
          actorId: actor.id,
          action: 'approve',
          before: fresh,
          after: updated,
        },
        tx,
      );
      await this.eventBus.emit(
        tx,
        ABSENCE_EVENTS.UPDATED,
        { absenceId: updated.id, userId: updated.userId },
        { actorId: actor.id, aggregateType: 'absence', aggregateId: updated.id },
      );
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
      const shifted =
        updated.type === 'sick' && dto.vacationAdjust && dto.vacationAdjust !== 'none'
          ? await adjustConfirmedVacations(
              { absences: this.absences, history: this.history, eventBus: this.eventBus },
              dto.vacationAdjust,
              updated,
              scope,
              tx,
            )
          : [];
      const [absence, ...adjusted] = await this.queries.toDtos([updated, ...shifted], scope, tx);
      return { ...absence!, adjusted };
    });
  }

  /** Отклонить заявку (`planned -> rejected`) с фиксацией обязательной причины отказа. */
  async reject(id: string, dto: RejectAbsenceBody, actor: AuthUser): Promise<Absence> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canApproveAbsence(scope, before.userId)) {
      throw DomainException.forbidden('Cannot reject this absence');
    }

    return this.txRunner.run(async (tx) => {
      const fresh = await this.lockAndAssertPending(id, before.userId, scope, tx);
      const now = new Date();
      const updated = await this.absences.update(
        id,
        {
          status: 'rejected',
          decisionComment: dto.comment,
          decidedById: actor.id,
          decidedAt: now,
          employeeSeenAt: fresh.userId === actor.id ? now : null,
          employeeSeenTier: fresh.userId === actor.id ? 'rejected' : null,
        },
        tx,
      );
      await this.history.append(
        {
          absenceId: id,
          userId: updated.userId,
          actorId: actor.id,
          action: 'reject',
          before: fresh,
          after: updated,
        },
        tx,
      );
      await this.eventBus.emit(
        tx,
        ABSENCE_EVENTS.UPDATED,
        { absenceId: updated.id, userId: updated.userId },
        { actorId: actor.id, aggregateType: 'absence', aggregateId: updated.id },
      );
      await this.eventBus.emit(
        tx,
        ABSENCE_EVENTS.REJECTED,
        {
          absenceId: updated.id,
          userId: updated.userId,
          type: updated.type,
          startDate: updated.startDate,
          endDate: updated.endDate,
          decisionComment: dto.comment,
        },
        { actorId: actor.id, aggregateType: 'absence', aggregateId: updated.id },
      );
      const [result] = await this.queries.toDtos([updated], scope, tx);
      return result!;
    });
  }

  /** Взять транзакционную блокировку сотрудника и перепроверить статус `planned` под локом. */
  private async lockAndAssertPending(
    id: string,
    userId: string,
    scope: AbsenceScope,
    tx: TransactionClient,
  ): Promise<AbsenceRecord> {
    await this.absences.lockUser(tx, userId);
    const fresh = await this.absences.findById(id, tx);
    if (!fresh) throw DomainException.notFound('Absence not found');
    if (!canApproveAbsence(scope, fresh.userId)) {
      throw DomainException.forbidden('Cannot decide this absence');
    }
    if (fresh.status !== 'planned') {
      throw new DomainException(
        ErrorCode.ABSENCE_STATUS_CONFLICT,
        'Absence is not pending approval',
        { currentStatus: fresh.status },
      );
    }
    return fresh;
  }
}
