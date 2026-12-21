import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  ABSENCE_TYPES,
  DEFAULT_ABSENCE_SETTINGS,
  ErrorCode,
  canAddAbsence,
  canCreateConfirmedAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  type Absence,
  type AbsenceEventType,
  type AbsenceSettings,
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
import { AbsenceAccessService, type AbsenceScope } from './absence-access.service.js';
import { AbsenceHistoryRepository } from './absence-history.repository.js';
import {
  assertPeriodAndTime,
  diffAbsencePatch,
  isUniqueViolation,
  normalizeComment,
  typeNotAllowed,
} from './absence-mutations.helper.js';
import {
  applyAbsenceStatusAndUrgencyPatch,
  assertActiveAbsenceEmployees,
  buildCreateAbsenceState,
  emitAbsenceRequestedIfRecipients,
  emitAbsenceUpdateEffects,
  validateAbsencePatch,
} from './absence-state-transition.helper.js';
import { adjustConfirmedVacations } from './absence-vacation-adjust.helper.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesSettingsService } from './absences-settings.service.js';
import { AbsencesRepository, type AbsenceRecord } from './absences.repository.js';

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
    await assertActiveAbsenceEmployees(this.profiles, dto.userId, substituteId, true);
    // Получателей кадровых уведомлений вычисляем ДО открытия интерактивной транзакции,
    // чтобы `org.subordinateIds` не выполнял чтение мимо `tx` (защита от pool-starvation).
    const approverRecipients =
      status === 'planned' ? await this.access.resolveApproverRecipients(dto.userId, actor.id) : [];
    try {
      return await this.txRunner.run(async (tx) => {
        await this.absences.lockUser(tx, dto.userId);
        if (dto.endDate === null) await this.assertNoOpenEnded(dto.userId, null, tx);
        const now = new Date();
        const settings = await this.readSettings(tx);
        const { writeExtra, urgency } = buildCreateAbsenceState(
          dto,
          status,
          actor.id,
          now,
          settings,
        );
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
          await emitAbsenceRequestedIfRecipients(
            this.eventBus,
            tx,
            created,
            actor.id,
            urgency.isUrgent,
            approverRecipients,
          );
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
    validateAbsencePatch(scope, before, prePatch);
    const preSub = prePatch.substituteId;
    if (preSub) await assertActiveAbsenceEmployees(this.profiles, before.userId, preSub, false);
    const approverRecipients =
      before.status === 'planned' || prePatch.status === 'planned'
        ? await this.access.resolveApproverRecipients(before.userId, actor.id)
        : [];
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
        const next = validateAbsencePatch(scope, fresh, patch);
        const checkUser = fresh.status !== 'confirmed' && next.status === 'confirmed';
        const sub = patch.substituteId && patch.substituteId !== preSub ? patch.substituteId : null;
        if (checkUser || sub) {
          await assertActiveAbsenceEmployees(this.profiles, fresh.userId, sub, checkUser, tx);
        }
        if (next.endDate === null) await this.assertNoOpenEnded(fresh.userId, id, tx);

        const now = new Date();
        const settings = await this.readSettings(tx);
        const effects = applyAbsenceStatusAndUrgencyPatch(
          fresh,
          next,
          patch,
          actor.id,
          now,
          settings,
        );
        const updated = await this.absences.update(id, patch, tx);
        // Перевод плановой non-restricted заявки в `confirmed` через PATCH фиксируется в истории как `approve`.
        const isApproval =
          fresh.status === 'planned' &&
          updated.status === 'confirmed' &&
          !ABSENCE_TYPES[updated.type].restricted;
        await this.history.append(
          {
            absenceId: id,
            userId: updated.userId,
            actorId: actor.id,
            action: isApproval ? 'approve' : 'update',
            before: fresh,
            after: updated,
          },
          tx,
        );
        await this.emit(tx, ABSENCE_EVENTS.UPDATED, updated, actor.id);
        await emitAbsenceUpdateEffects(
          { eventBus: this.eventBus },
          tx,
          updated,
          actor.id,
          effects,
          approverRecipients,
        );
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

  private readSettings(tx?: TransactionClient): Promise<Pick<AbsenceSettings, 'rules'>> {
    return this.settingsService
      ? this.settingsService.get(tx)
      : Promise.resolve(DEFAULT_ABSENCE_SETTINGS);
  }

  private emit(tx: TransactionClient, type: AbsenceEventType, rec: AbsenceRecord, actorId: string) {
    return this.eventBus.emit(
      tx,
      type,
      { absenceId: rec.id, userId: rec.userId },
      { actorId, aggregateType: 'absence', aggregateId: rec.id },
    );
  }

  private async dtoOf(record: AbsenceRecord, scope: AbsenceScope, tx?: TransactionClient) {
    return (await this.queries.toDtos([record], scope, tx))[0]!;
  }
}
