import { Inject, Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  ErrorCode,
  canAddAbsence,
  canEditAbsence,
  canManageAbsencesOf,
  checkAbsencePeriod,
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
import { AbsencesQueryService } from './absences-query.service.js';
import {
  AbsencesRepository,
  type AbsencePatch,
  type AbsenceRecord,
} from './absences.repository.js';

const PATCH_KEYS = [
  'type',
  'status',
  'startDate',
  'endDate',
  'startTime',
  'endTime',
  'comment',
  'substituteId',
] as const;

/** Нарушение уникального индекса (второй открытый период) — Prisma P2002. */
const isUniqueViolation = (error: unknown): boolean =>
  (error as { code?: string }).code === 'P2002';

const employeeInvalid = (field: 'userId' | 'substituteId', reason: string): DomainException =>
  new DomainException(ErrorCode.ABSENCE_EMPLOYEE_INVALID, 'Employee is not eligible', {
    field,
    reason,
  });

const typeNotAllowed = (type: string): DomainException =>
  new DomainException(ErrorCode.ABSENCE_TYPE_NOT_ALLOWED, 'Absence type is not self-service', {
    type,
  });

/** Пустой комментарий хранится как отсутствие комментария. */
const normalizeComment = (comment: string | null | undefined): string | null =>
  comment ? comment : null;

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
            status: dto.status ?? 'confirmed',
            startDate: dto.startDate,
            startTime: dto.startTime ?? null,
            endTime: dto.endTime ?? null,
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
        const shifted = await this.adjustVacations(dto.vacationAdjust, created, scope, tx);
        await this.emit(tx, ABSENCE_EVENTS.CREATED, created, actor.id);
        const [absence, ...adjusted] = await this.queries.toDtos([created, ...shifted], scope, tx);
        return { ...absence!, adjusted };
      });
    } catch (error) {
      if (isUniqueViolation(error)) await this.assertNoOpenEnded(dto.userId, null);
      throw error;
    }
  }

  async update(id: string, dto: UpdateAbsenceBody, actor: AuthUser): Promise<Absence> {
    const before = await this.absences.findById(id);
    if (!before) throw DomainException.notFound('Absence not found');
    const scope = await this.access.scopeOf(actor);
    if (!canEditAbsence(scope, before)) throw DomainException.forbidden('Cannot edit this absence');

    const patch: AbsencePatch = {};
    const input: AbsencePatch = { ...dto, comment: normalizeCommentPatch(dto.comment) };
    for (const key of PATCH_KEYS) {
      if (input[key] !== undefined && input[key] !== before[key]) {
        Object.assign(patch, { [key]: input[key] });
      }
    }
    if (Object.keys(patch).length === 0) return this.dtoOf(before, scope);

    const next = { ...before, ...patch };
    if (patch.type && !canAddAbsence(scope, before.userId, next.type)) {
      throw typeNotAllowed(next.type);
    }
    const issue = checkAbsencePeriod(next);
    if (issue) {
      throw new DomainException(ErrorCode.ABSENCE_PERIOD_INVALID, 'Absence period is invalid', {
        reason: issue,
      });
    }
    if (patch.substituteId) await this.assertEmployees(before.userId, patch.substituteId, false);
    try {
      return await this.txRunner.run(async (tx) => {
        await this.absences.lockUser(tx, before.userId);
        // Повторная сверка на свежей записи: пока ждали лок, кадры могли
        // сменить причину на закрытую — право считается по актуальной.
        const fresh = await this.absences.findById(id, tx);
        if (!fresh || !canEditAbsence(scope, fresh)) {
          throw DomainException.forbidden('Cannot edit this absence');
        }
        if (next.endDate === null) await this.assertNoOpenEnded(before.userId, id, tx);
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
      await this.absences.delete(id, tx);
      await this.history.append(
        { absenceId: id, userId: before.userId, actorId: actor.id, action: 'delete', before },
        tx,
      );
      await this.emit(tx, ABSENCE_EVENTS.DELETED, before, actor.id);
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
      const updated = await this.absences.update(shift.id, { endDate: shift.endDate }, tx);
      const was = editable.find((vacation) => vacation.id === shift.id);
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

/** Правка комментария: пустая строка стирает его, отсутствие поля — не трогает. */
function normalizeCommentPatch(comment: string | null | undefined): string | null | undefined {
  return comment === undefined ? undefined : normalizeComment(comment);
}
