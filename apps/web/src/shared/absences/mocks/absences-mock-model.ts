import {
  ABSENCE_UPCOMING_DAYS,
  DEFAULT_ABSENCE_SETTINGS,
  Permission,
  absenceCovers,
  canApproveAbsence,
  canEditAbsence,
  canSeeAbsenceDetails,
  pickPrimaryAbsence,
  planVacationAdjust,
  publicAbsenceType,
  shiftAbsenceDate,
  type Absence,
  type AbsenceSettings,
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

/** Текущие настройки напоминаний в памяти мок-сервера (#1485). */
export let mockAbsenceSettings: AbsenceSettings = {
  rules: structuredClone(DEFAULT_ABSENCE_SETTINGS.rules),
  notifyEmployee: DEFAULT_ABSENCE_SETTINGS.notifyEmployee,
  updatedAt: null,
};

/** Обновляет настройки напоминаний в памяти мок-сервера. */
export function setMockAbsenceSettings(next: AbsenceSettings): void {
  mockAbsenceSettings = next;
}

/** Сбрасывает настройки напоминаний мока к умолчаниям ТК РБ (для тестов). */
export function resetMockAbsenceSettings(): void {
  mockAbsenceSettings = {
    rules: structuredClone(DEFAULT_ABSENCE_SETTINGS.rules),
    notifyEmployee: DEFAULT_ABSENCE_SETTINGS.notifyEmployee,
    updatedAt: null,
  };
}

/** Область ведения актёра моков — по его правам, как `AbsenceAccessService`. */
export function mockAbsenceScope(): AbsenceViewerScope {
  const actor = getMockActor();
  const all = actor.permissions.includes(Permission.ABSENCE_MANAGE);
  const leads = !all && actor.permissions.includes(Permission.ABSENCE_MANAGE_SUBORDINATES);
  const canApprove = actor.permissions.includes(Permission.ABSENCE_APPROVE);
  return {
    actorId: actor.id,
    all,
    subordinateIds: new Set(leads ? mockSubordinateIds(actor.id) : []),
    canApprove,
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
    decisionComment: details ? record.decisionComment : null,
    decidedBy: details ? refOf(record.decidedById) : null,
    decidedAt: details ? record.decidedAt : null,
    substitute: refOf(record.substituteId),
    createdBy: details ? refOf(record.createdById) : null,
    canEdit: canEditAbsence(scope, record),
    canApprove: record.status === 'planned' && canApproveAbsence(scope, record.userId),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

const overlaps = (record: MockAbsence, from: string, to: string): boolean =>
  record.startDate <= to && (record.endDate === null || record.endDate >= from);

/** Записи, задевающие окно, в порядке сервера (начало, затем id); `rejected` скрыт. */
export function mockAbsencesInWindow(from: string, to: string, userId?: string): MockAbsence[] {
  return demoAbsences
    .filter(
      (record) =>
        record.status !== 'rejected' &&
        overlaps(record, from, to) &&
        (!userId || record.userId === userId),
    )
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
    // План («по графику») и уволенные сотрудники не считаются текущим отсутствием: паритет с сервером (W9-12).
    if (record.status !== 'confirmed' || !mockIsActiveUser(record.userId)) continue;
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

/** Открытый период сотрудника (не больше одного), кроме `exceptId` и отклонённых. */
export function mockOpenEnded(userId: string, exceptId: string | null): MockAbsence | undefined {
  return demoAbsences.find(
    (record) =>
      record.userId === userId &&
      record.endDate === null &&
      record.status !== 'rejected' &&
      record.id !== exceptId,
  );
}

/** Применяет сдвиг оформленных трудовых отпусков при больничном (ст. 171 ТК РБ). */
export function applyMockVacationAdjust(
  record: MockAbsence,
  adjust: 'extend' | 'cut' | 'none' | undefined,
  now: string,
): MockAbsence[] {
  if (record.type !== 'sick' || !adjust || adjust === 'none') return [];
  const vacations = mockAbsencesInWindow(
    record.startDate,
    record.endDate ?? record.startDate,
    record.userId,
  ).filter((item) => item.type === 'vacation' && item.status === 'confirmed');
  const adjusted: MockAbsence[] = [];
  for (const shift of planVacationAdjust(adjust, record, vacations)) {
    const vacation = demoAbsences.find((item) => item.id === shift.id);
    if (!vacation) continue;
    vacation.endDate = shift.endDate;
    vacation.updatedAt = now;
    adjusted.push(vacation);
  }
  return adjusted;
}
