import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  ABSENCE_HISTORY_LIMIT,
  ABSENCE_UPCOMING_DAYS,
  absenceCovers,
  absenceHistorySnapshotSchema,
  canSeeAbsenceDetails,
  pickPrimaryAbsence,
  publicAbsenceType,
  shiftAbsenceDate,
  type Absence,
  type AbsenceHistoryEntry,
  type AbsenceHistoryQuery,
  type AbsenceHistorySnapshot,
  type AbsenceList,
  type AbsenceManageScope,
  type AuthUser,
  type CurrentAbsence,
  type CurrentAbsences,
  type ListAbsencesQuery,
  type UserRef,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import {
  FILTER_ACTOR_RESOLVER,
  type FilterActorResolver,
} from '../../core/ports/filter-actor-resolver.port.js';
import {
  ORG_STRUCTURE_READER,
  type OrgStructureReader,
} from '../../core/ports/org-structure.port.js';
import { USER_PROFILE_READER, type UserProfileReader } from '../../core/ports/user-profile.port.js';
import { companyDate, companyDayBounds } from '../../core/time/company-time.js';
import { SAVED_VIEW_READER, type SavedViewReader } from '../views/ports/saved-view-reader.port.js';
import { AbsenceAccessService, type AbsenceScope } from './absence-access.service.js';
import { extractExplicitPositiveUserIds, filterMaskedAbsences } from './absence-filter.helper.js';
import { DomainException } from '../../core/errors/domain-exception.js';
import { absenceRefIds, toAbsenceDto } from './absence-dto.mapper.js';
import { AbsenceHistoryRepository, type AbsenceHistoryRow } from './absence-history.repository.js';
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
    @Inject(USER_PROFILE_READER) private readonly profiles: UserProfileReader,
    private readonly historyLog: AbsenceHistoryRepository,
    @Optional() @Inject(ORG_STRUCTURE_READER) private readonly org?: OrgStructureReader,
    @Optional() @Inject(SAVED_VIEW_READER) private readonly savedViews?: SavedViewReader,
    @Optional() @Inject(FILTER_ACTOR_RESOLVER) private readonly actorResolver?: FilterActorResolver,
  ) {}

  /** График: все активные отсутствия (кроме отклонённых), задевающие окно, одним срезом (ADR-0057) + Контур Б (#1319).
   *  По умолчанию уволенные исключаются (`activeUsersOnly: true`), кроме явного `includeDeactivated`,
   *  выборки по `userId` или конкретных пользователей в позитивном правиле `user` (#1873). */
  async list(query: ListAbsencesQuery, actor: AuthUser): Promise<AbsenceList> {
    const viewTree =
      query.viewId && this.savedViews
        ? await this.savedViews.resolveFilterTree(query.viewId, 'absence', actor)
        : null;
    const allowAllDeactivated = Boolean(query.userId) || query.includeDeactivated === true;
    const explicitUserIds = allowAllDeactivated
      ? []
      : extractExplicitPositiveUserIds([viewTree, query.filterTree]);
    const [records, scope] = await Promise.all([
      this.absences.findWindow(query.from, query.to, {
        userId: query.userId,
        excludeStatus: 'rejected',
        activeUsersOnly: !allowAllDeactivated,
        ...(explicitUserIds.length > 0 ? { includeUserIds: explicitUserIds } : {}),
      }),
      this.access.scopeOf(actor),
    ]);
    // Маскировка (`publicAbsenceType`, скрытие комментария/автора) строго ДО фильтрации (I-F4).
    const items = await this.toDtos(records, scope);
    if (!query.viewId && !query.filterTree) {
      return { items, nextCursor: null };
    }
    const filtered = await filterMaskedAbsences({
      items,
      actor,
      viewId: query.viewId,
      resolvedViewTree: viewTree,
      filterTree: query.filterTree,
      savedViews: this.savedViews,
      actorResolver: this.actorResolver,
      org: this.org,
    });
    return { items: filtered, nextCursor: null };
  }

  /**
   * Статусы сотрудников на сегодня (день компании): действующее отсутствие —
   * главное по приоритету причины; если сегодня человек на месте — ближайшее
   * предстоящее в пределах `ABSENCE_UPCOMING_DAYS`.
   */
  async current(actor: AuthUser, now: Date = new Date()): Promise<CurrentAbsences> {
    const today = companyDate(now);
    const [records, scope] = await Promise.all([
      this.absences.findWindow(today, shiftAbsenceDate(today, ABSENCE_UPCOMING_DAYS), {
        status: 'confirmed',
        activeUsersOnly: true,
      }),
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
      // При нескольких предстоящих записях на ближайшую дату побеждает высший приоритет причины.
      const nearestStart = list[0]?.startDate;
      const upcoming = nearestStart
        ? pickPrimaryAbsence(list.filter((record) => record.startDate === nearestStart))
        : null;
      const record = active ?? upcoming;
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
        startTime: record.startTime,
        endTime: record.endTime,
        state,
        substitute: record.substituteId ? (refs.get(record.substituteId) ?? null) : null,
      })),
    };
  }

  /** Чьи отсутствия ведёт и согласует сотрудник: интерфейс включает добавление
   *  и кнопки согласования там, где сервер их примет (все / подчинённые; своё — всегда). */
  async scope(actor: AuthUser): Promise<AbsenceManageScope> {
    const scope = await this.access.scopeOf(actor);
    return {
      all: scope.all,
      subordinateIds: [...scope.subordinateIds],
      canApprove: scope.canApprove === true,
    };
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
   * История изменений (#1097): журнал `absence_history` — кто, когда, с кем и
   * что менял; свежие сверху. Кадры видят всё, руководитель — подчинённых и
   * себя, сотрудник — только свои записи.
   */
  async history(query: AbsenceHistoryQuery, actor: AuthUser): Promise<AbsenceHistoryEntry[]> {
    const scope = await this.access.scopeOf(actor);
    if (query.userId && !canSeeAbsenceDetails(scope, query.userId)) {
      throw DomainException.forbidden('Cannot see absences of this employee');
    }
    // Границы суток считаются по часовому поясу компании, чтобы ночные правки не уходили в прошлый день.
    const bounds = companyDayBounds(query.from, query.to);
    const rows = await this.historyLog.list({
      from: bounds.from,
      to: bounds.to,
      userId: query.userId,
      userIds: query.userId || scope.all ? undefined : [scope.actorId, ...scope.subordinateIds],
      action: query.action,
      limit: ABSENCE_HISTORY_LIMIT,
    });
    const refs = await this.refsOf(
      rows.flatMap((row) => (row.actorId ? [row.actorId, row.userId] : [row.userId])),
    );
    return rows.map((row) => toHistoryEntry(row, refs));
  }
}

const snapshotOf = (value: unknown): AbsenceHistorySnapshot | null => {
  const parsed = absenceHistorySnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const field = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;

function toHistoryEntry(row: AbsenceHistoryRow, refs: Map<string, UserRef>): AbsenceHistoryEntry {
  const otherChanges: AbsenceHistoryEntry['otherChanges'] = [];
  if (row.action === 'update') {
    if (field(row.before, 'comment') !== field(row.after, 'comment')) otherChanges.push('comment');
    if (field(row.before, 'substituteId') !== field(row.after, 'substituteId')) {
      otherChanges.push('substitute');
    }
  }
  return {
    id: row.id,
    absenceId: row.absenceId,
    action: row.action,
    actor: row.actorId ? (refs.get(row.actorId) ?? null) : null,
    employee: refs.get(row.userId) ?? null,
    createdAt: row.createdAt.toISOString(),
    before: snapshotOf(row.before),
    after: snapshotOf(row.after),
    otherChanges,
  };
}
