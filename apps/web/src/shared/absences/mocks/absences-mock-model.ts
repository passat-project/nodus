import {
  ABSENCE_UPCOMING_DAYS,
  Permission,
  absenceCovers,
  canEditAbsence,
  canSeeAbsenceDetails,
  pickPrimaryAbsence,
  publicAbsenceType,
  shiftAbsenceDate,
  type Absence,
  type AbsenceViewerScope,
  type CurrentAbsences,
  type UserRef,
} from '@nodus/contracts';

import { demoAbsences, type MockAbsence } from '../../mocks/data/absences.js';
import { demoUserListItems } from '../../mocks/data/users.js';
import { getMockActor } from '../../mocks/mock-actor.js';
import { localDay } from '../absence-status-store.js';

/**
 * Модель мок-домена отсутствий (#1097): те же правила, что у сервера, —
 * функциями контрактов (права, маска причины, главное отсутствие дня).
 * Мок отличается только источником данных: демо-график в памяти страницы.
 */

/** Подчинённые по демо-оргструктуре: вся цепочка вниз по `managerId`. */
export function mockSubordinateIds(userId: string): string[] {
  const result = new Set<string>();
  const queue = [userId];
  while (queue.length > 0) {
    const manager = queue.shift();
    for (const user of demoUserListItems) {
      if (user.managerId === manager && !result.has(user.id) && user.id !== userId) {
        result.add(user.id);
        queue.push(user.id);
      }
    }
  }
  return [...result];
}

/** Область ведения актёра моков — по его правам, как `AbsenceAccessService`. */
export function mockAbsenceScope(): AbsenceViewerScope {
  const actor = getMockActor();
  const all = actor.permissions.includes(Permission.ABSENCE_MANAGE);
  const leads = !all && actor.permissions.includes(Permission.ABSENCE_MANAGE_SUBORDINATES);
  return {
    actorId: actor.id,
    all,
    subordinateIds: new Set(leads ? mockSubordinateIds(actor.id) : []),
  };
}

function refOf(id: string | null): UserRef | null {
  const user = id ? demoUserListItems.find((item) => item.id === id) : undefined;
  return user ? { id: user.id, displayName: user.displayName, avatarUrl: user.avatarUrl } : null;
}

/** Действующий ли сотрудник: отсутствие вносится только работающим. */
export function mockIsActiveUser(id: string): boolean {
  return demoUserListItems.some((item) => item.id === id && item.status === 'active');
}

export function toMockAbsenceDto(record: MockAbsence, scope: AbsenceViewerScope): Absence {
  const details = canSeeAbsenceDetails(scope, record.userId);
  return {
    id: record.id,
    userId: record.userId,
    type: publicAbsenceType(record.type, details),
    status: record.status,
    startDate: record.startDate,
    startTime: record.startTime,
    endTime: record.endTime,
    endDate: record.endDate,
    comment: details ? record.comment : null,
    substitute: refOf(record.substituteId),
    createdBy: details ? refOf(record.createdById) : null,
    canEdit: canEditAbsence(scope, record),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

const overlaps = (record: MockAbsence, from: string, to: string): boolean =>
  record.startDate <= to && (record.endDate === null || record.endDate >= from);

/** Записи, задевающие окно, в порядке сервера (начало, затем id). */
export function mockAbsencesInWindow(from: string, to: string, userId?: string): MockAbsence[] {
  return demoAbsences
    .filter((record) => overlaps(record, from, to) && (!userId || record.userId === userId))
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
}

/** Статусы на сегодня: действующее (главное по приоритету) либо ближайшее. */
export function mockCurrentAbsences(scope: AbsenceViewerScope): CurrentAbsences {
  const today = localDay(new Date());
  const byUser = new Map<string, MockAbsence[]>();
  for (const record of mockAbsencesInWindow(
    today,
    shiftAbsenceDate(today, ABSENCE_UPCOMING_DAYS),
  )) {
    // План («по графику») — не отсутствие: те же правила, что на сервере.
    if (record.status !== 'confirmed') continue;
    const list = byUser.get(record.userId);
    if (list) list.push(record);
    else byUser.set(record.userId, [record]);
  }
  const items: CurrentAbsences['items'] = [];
  for (const list of byUser.values()) {
    const active = pickPrimaryAbsence(list.filter((record) => absenceCovers(record, today)));
    const nearestStart = list[0]?.startDate;
    const upcoming = nearestStart
      ? pickPrimaryAbsence(list.filter((record) => record.startDate === nearestStart))
      : null;
    const record = active ?? upcoming;
    if (!record) continue;
    items.push({
      userId: record.userId,
      absenceId: record.id,
      type: publicAbsenceType(record.type, canSeeAbsenceDetails(scope, record.userId)),
      startDate: record.startDate,
      endDate: record.endDate,
      startTime: record.startTime,
      endTime: record.endTime,
      state: active ? 'active' : 'upcoming',
      substitute: refOf(record.substituteId),
    });
  }
  return { today, items };
}

/** Открытый период сотрудника (не больше одного), кроме записи `exceptId`. */
export function mockOpenEnded(userId: string, exceptId: string | null): MockAbsence | undefined {
  return demoAbsences.find(
    (record) => record.userId === userId && record.endDate === null && record.id !== exceptId,
  );
}
