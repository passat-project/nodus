import { Inject, Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  ErrorCode,
  canAddAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  planVacationAdjust,
  type Absence,
  type AbsenceEventType,
  type AuthUser,
  type CreateAbsenceBody,
  type CreateAbsenceResult,
  type UpdateAbsenceBody,
  type VacationAdjust,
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
  employeeInvalid,
  isUniqueViolation,
  normalizeComment,
  typeNotAllowed,
} from './absence-mutations.helper.js';
import { AbsencesQueryService } from './absences-query.service.js';
import { AbsencesRepository, type AbsenceRecord } from './absences.repository.js';

/**
 * Мутации графика отсутствий (#1097). Каждая — транзакция + событие outbox
 * (I9); аудит пишет контроллер (`@Audit`). Права: кадры — всех, руководитель
 * — подчинённых, сотрудник — своё, внесённое им самим (I8, сервер — истина).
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
  ) {}

  async create(dto: CreateAbsenceBody, actor: AuthUser): Promise<CreateAbsenceResult> {
    const scope = await this.access.scopeOf(actor);
    if (!canAddAbsence(scope, dto.userId, dto.type)) {
      if (dto.userId !== actor.id && !canManageAbsencesOf(scope, dto.userId)) {
        throw DomainException.forbidden('Cannot manage absences of this employee');
      }
      throw typeNotAllowed(dto.type);
    }
    const status = dto.status ?? 'confirmed';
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
        // Сначала событие создания больничного, затем — события сдвинутых отпусков.
        await this.emit(tx, ABSENCE_EVENTS.CREATED, created, actor.id);
        const shifted = await this.adjustVacations(dto.vacationAdjust, created, scope, tx);
        const [absence, ...adjusted] = await this.queries.toDtos([created, ...shifted], scope, tx);
        return { ...absence!, adjusted };
      });
    } catch (error) {
      if (isUniqueViolation(error)) await this.assertNoOpenEnded(dto.userId, null);
      throw error;
    }
  }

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

    // Быстрый выход для явного no-op до взятия транзакционной блокировки.
    const prePatch = diffAbsencePatch(before, dto);
    if (Object.keys(prePatch).length === 0) {
      options?.onNoop?.();
      return this.dtoOf(before, scope);
    }

    const preNext = { ...before, ...prePatch };
    if (prePatch.type && !canAddAbsence(scope, before.userId, preNext.type)) {
      throw typeNotAllowed(preNext.type);
    }
    assertPeriodAndTime(preNext);
    if (prePatch.substituteId) {
      await this.assertEmployees(before.userId, prePatch.substituteId, false);
    }
    try {
      return await this.txRunner.run(async (tx) => {
        await this.absences.lockUser(tx, before.userId);
        // Повторная сверка на свежей записи под локом: исключает TOCTOU-гонки
        // с параллельным редактированием, удалением и сдвигом отпусков.
        const fresh = await this.absences.findById(id, tx);
        if (!fresh) throw DomainException.notFound('Absence not found');
        if (!canEditAbsence(scope, fresh)) {
          throw DomainException.forbidden('Cannot edit this absence');
        }
        const patch = diffAbsencePatch(fresh, dto);
        if (Object.keys(patch).length === 0) {
          options?.onNoop?.();
          return this.dtoOf(fresh, scope, tx);
        }
        const next = { ...fresh, ...patch };
        if (patch.type && !canAddAbsence(scope, fresh.userId, next.type)) {
          throw typeNotAllowed(next.type);
        }
        assertPeriodAndTime(next);
        if (patch.substituteId && patch.substituteId !== prePatch.substituteId) {
          await this.assertEmployees(fresh.userId, patch.substituteId, false);
        }
        if (next.endDate === null) await this.assertNoOpenEnded(fresh.userId, id, tx);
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
        return this.dtoOf(updated, scope, tx);
      });
    } catch (error) {
      if (isUniqueViolation(error)) await this.assertNoOpenEnded(before.userId, id);
      throw error;
    }
  }

  async remove(id: string, actor: AuthUser): Promise<void> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canEditAbsence(scope, before)) {
      throw DomainException.forbidden('Cannot delete this absence');
    }
    await this.txRunner.run(async (tx) => {
      await this.absences.lockUser(tx, before.userId);
      // Повторная проверка под блокировкой: кадры могли сменить тип на закрытый
      // или удалить запись параллельно.
      const fresh = await this.absences.findById(id, tx);
      if (!fresh) throw DomainException.notFound('Absence not found');
      if (!canEditAbsence(scope, fresh)) {
        throw DomainException.forbidden('Cannot delete this absence');
      }
      await this.absences.delete(id, tx);
      await this.history.append(
        {
          absenceId: id,
          userId: fresh.userId,
          actorId: actor.id,
          action: 'delete',
          before: fresh,
        },
        tx,
      );
      await this.emit(tx, ABSENCE_EVENTS.DELETED, fresh, actor.id);
    });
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

  /** Больничный поверх отпуска (ст. 171 ТК РБ): продлить или обрезать отпуска
   *  сотрудника в той же транзакции; на каждый изменённый — своё событие. */
  private async adjustVacations(
    mode: VacationAdjust | undefined,
    sick: AbsenceRecord,
    scope: AbsenceScope,
    tx: TransactionClient,
  ): Promise<AbsenceRecord[]> {
    if (!mode || mode === 'none' || sick.type !== 'sick') return [];
    const vacations = await this.absences.findWindow(
      sick.startDate,
      sick.endDate ?? sick.startDate,
      { userId: sick.userId, type: 'vacation' },
      tx,
    );
    const shifted: AbsenceRecord[] = [];
    // Сдвигаем только отпуска, которые актор вправе менять: иначе сотрудник
    // своим больничным продлевал бы отпуск, оформленный кадрами.
    const editable = vacations.filter((vacation) => canEditAbsence(scope, vacation));
    for (const shift of planVacationAdjust(mode, sick, editable)) {
      const was = editable.find((vacation) => vacation.id === shift.id);
      const clearTime =
        was !== undefined &&
        shift.endDate !== was.startDate &&
        (was.startTime !== null || was.endTime !== null);
      if (was) {
        assertPeriodAndTime({
          ...was,
          endDate: shift.endDate,
          startTime: clearTime ? null : was.startTime,
          endTime: clearTime ? null : was.endTime,
        });
      }
      const updated = await this.absences.update(
        shift.id,
        clearTime
          ? { endDate: shift.endDate, startTime: null, endTime: null }
          : { endDate: shift.endDate },
        tx,
      );
      await this.history.append(
        {
          absenceId: shift.id,
          userId: updated.userId,
          actorId: scope.actorId,
          action: 'update',
          before: was,
          after: updated,
        },
        tx,
      );
      await this.emit(tx, ABSENCE_EVENTS.UPDATED, updated, scope.actorId);
      shifted.push(updated);
    }
    return shifted;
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
