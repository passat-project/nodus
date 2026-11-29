import { Inject, Injectable } from '@nestjs/common';
import {
  ABSENCE_UPCOMING_DAYS,
  absenceCovers,
  canSeeAbsenceDetails,
  pickPrimaryAbsence,
  publicAbsenceType,
  shiftAbsenceDate,
  type Absence,
  type AbsenceHistoryEntry,
  type AbsenceHistoryQuery,
  type AbsenceList,
  type AbsenceManageScope,
  type AuthUser,
  type CurrentAbsence,
  type CurrentAbsences,
  type ListAbsencesQuery,
  type UserRef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { companyDate } from '../../core/time/company-time.js';
import { AbsenceAccessService, type AbsenceScope } from './absence-access.service.js';
import { AuditRepository } from '../../core/audit/audit.repository.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { absenceRefIds, toAbsenceDto } from './absence-dto.mapper.js';
import { AbsencesRepository, type AbsenceRecord } from './absences.repository.js';

/**
 * Чтение отсутствий: срез окна графика и статусы «кого сейчас нет» для
 * значков по порталу. Смотреть могут все сотрудники; что именно видно
 * (причина без маски, комментарий) — решает область зрителя.
 */
@Injectable()
export class AbsencesQueryService {
  constructor(
    private readonly absences: AbsencesRepository,
    private readonly access: AbsenceAccessService,
    private readonly audit: AuditRepository,
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
  ) {}

  /** График: все отсутствия, задевающие окно, одним срезом (ADR-0057). */
  async list(query: ListAbsencesQuery, actor: AuthUser): Promise<AbsenceList> {
    const [records, scope] = await Promise.all([
      this.absences.findWindow(query.from, query.to, { userId: query.userId }),
      this.access.scopeOf(actor),
    ]);
    return { items: await this.toDtos(records, scope), nextCursor: null };
  }

  /**
   * Статусы сотрудников на сегодня (день компании): действующее отсутствие —
   * главное по приоритету причины; если сегодня человек на месте — ближайшее
   * предстоящее в пределах `ABSENCE_UPCOMING_DAYS`.
   */
  async current(actor: AuthUser, now: Date = new Date()): Promise<CurrentAbsences> {
    const today = companyDate(now);
    const [records, scope] = await Promise.all([
      this.absences.findWindow(today, shiftAbsenceDate(today, ABSENCE_UPCOMING_DAYS)),
      this.access.scopeOf(actor),
    ]);
    // «По графику» — план, а не отсутствие: человек работает, пока отпуск не
    // оформлен приказом. Значки по всему порталу врут, если пустить план сюда.
    const byUser = new Map<string, AbsenceRecord[]>();
    for (const record of records) {
      if (record.status !== 'confirmed') continue;
      const list = byUser.get(record.userId);
      if (list) list.push(record);
      else byUser.set(record.userId, [record]);
    }
    const picked: { record: AbsenceRecord; state: CurrentAbsence['state'] }[] = [];
    for (const list of byUser.values()) {
      const active = pickPrimaryAbsence(list.filter((record) => absenceCovers(record, today)));
      // Выборка упорядочена по началу: первая запись — ближайшее отсутствие.
      const record = active ?? list[0];
      if (record) picked.push({ record, state: active ? 'active' : 'upcoming' });
    }
    const refs = await this.refsOf(
      picked.flatMap(({ record }) => (record.substituteId ? [record.substituteId] : [])),
    );
    return {
      today,
      items: picked.map(({ record, state }) => ({
        userId: record.userId,
        absenceId: record.id,
        type: publicAbsenceType(record.type, canSeeAbsenceDetails(scope, record.userId)),
        startDate: record.startDate,
        endDate: record.endDate,
        state,
        substitute: record.substituteId ? (refs.get(record.substituteId) ?? null) : null,
      })),
    };
  }

  /** Чьи отсутствия ведёт сотрудник: интерфейс включает добавление там, где
   *  сервер его примет (все / подчинённые; своё — всегда). */
  async scope(actor: AuthUser): Promise<AbsenceManageScope> {
    const scope = await this.access.scopeOf(actor);
    return { all: scope.all, subordinateIds: [...scope.subordinateIds] };
  }

  /** DTO записей для зрителя; `tx` — чтение имён по соединению транзакции. */
  async toDtos(
    records: readonly AbsenceRecord[],
    scope: AbsenceScope,
    tx?: TransactionClient,
  ): Promise<Absence[]> {
    const refs = await this.refsOf(absenceRefIds(records), tx);
    return records.map((record) => toAbsenceDto(record, scope, refs));
  }

  private async refsOf(ids: string[], tx?: TransactionClient): Promise<Map<string, UserRef>> {
    const unique = [...new Set(ids)];
    const refs = unique.length > 0 ? await this.profiles.findRefs(unique, tx) : [];
    return new Map(refs.map((ref) => [ref.id, ref]));
  }

  /**
   * История изменений (#1097): журнал аудита по отсутствиям видимых людей.
   * Отдаём свежие сверху; «что тронуто» — ключи присланного патча.
   */
  async history(query: AbsenceHistoryQuery, actor: AuthUser): Promise<AbsenceHistoryEntry[]> {
    const scope = await this.access.scopeOf(actor);
    if (query.userId && !canSeeAbsenceDetails(scope, query.userId)) {
      throw DomainException.forbidden('Cannot see absences of this employee');
    }
    const records = await this.absences.findWindow(query.from, query.to, {
      userId: query.userId,
    });
    const visible = records.filter((record) => canSeeAbsenceDetails(scope, record.userId));
    const entries = await this.audit.listByEntities({
      entityType: 'absence',
      entityIds: visible.map((record) => record.id),
      from: new Date(`${query.from}T00:00:00.000Z`),
      to: new Date(`${query.to}T23:59:59.999Z`),
      limit: 200,
    });
    const refs = await this.refsOf(
      entries.flatMap((entry) => (entry.actorId ? [entry.actorId] : [])),
    );
    return entries.map((entry) => ({
      id: entry.id,
      absenceId: entry.entityId,
      action:
        entry.action === 'absence.create'
          ? 'create'
          : entry.action === 'absence.update'
            ? 'update'
            : entry.action === 'absence.delete'
              ? 'delete'
              : 'other',
      actor: entry.actorId ? (refs.get(entry.actorId) ?? null) : null,
      createdAt: entry.createdAt.toISOString(),
      fields: Object.keys((entry.details ?? {}) as Record<string, unknown>).filter(
        (key) => key !== 'id' && key !== 'userId',
      ),
    }));
  }
}
