import type { AbsenceStatus, AbsenceType } from '@nodus/contracts';

import { isoAgo, isoDateIn } from './dates.js';
import { userIds } from './users.js';

/** Отсутствие мок-мира — та же форма, что строка таблицы `absences`. */
export interface MockAbsence {
  id: string;
  userId: string;
  type: AbsenceType;
  status: AbsenceStatus;
  startDate: string;
  endDate: string | null;
  /** Время частичного дня (HH:MM); null у обоих — весь день. */
  startTime: string | null;
  endTime: string | null;
  comment: string | null;
  substituteId: string | null;
  createdById: string | null;
  createdAt: string;
  updatedAt: string;
}

const aid = (n: number): string => `ab000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let seq = 0;

/** Запись демо-графика: даты — смещением от сегодня, чтобы демо всегда
 *  было «живым» (кто-то в отпуске прямо сейчас, кто-то уходит на днях). */
function mk(
  userId: string,
  type: AbsenceType,
  from: number,
  to: number | null,
  extra: Partial<
    Pick<
      MockAbsence,
      'status' | 'comment' | 'substituteId' | 'createdById' | 'startTime' | 'endTime'
    >
  > = {},
): MockAbsence {
  seq += 1;
  const stamp = isoAgo(Math.max(1, 20 - seq));
  return {
    id: aid(seq),
    userId,
    type,
    status: extra.status ?? 'confirmed',
    startDate: isoDateIn(from),
    endDate: to === null ? null : isoDateIn(to),
    startTime: extra.startTime ?? null,
    endTime: extra.endTime ?? null,
    comment: extra.comment ?? null,
    substituteId: extra.substituteId ?? null,
    // По умолчанию запись вносит отдел кадров (О. Карпович).
    createdById: extra.createdById ?? userIds.karpovich,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

const u = userIds;

/**
 * Демо-график отсутствий (#1097). Сейчас отсутствуют: Воронина (отпуск, её
 * замещает Поломар), Маторин (больничный без даты выхода), Кураленя
 * (командировка). На днях уходят: Поломар (отгул), Акулич (отпуск). Дальше —
 * годовой график отпусков (план) и история — чтобы масштабы «квартал» и
 * «год» были содержательными.
 */
export const demoAbsences: MockAbsence[] = [
  mk(u.voronina, 'vacation', -3, 10, { substituteId: u.polomar }),
  mk(u.matorin, 'sick', -2, null, { comment: 'Больничный лист обещал принести при выходе' }),
  mk(u.kuralenya, 'business_trip', 0, 2, {
    comment: 'Авторский надзор, объект в Гродно',
    createdById: u.vinnichek,
    substituteId: u.akulich,
  }),
  mk(u.polomar, 'day_off', 3, 3, { createdById: u.polomar }),
  mk(u.akulich, 'vacation', 6, 19, { substituteId: u.kuralenya }),
  mk(u.klevantovich, 'study', 21, 34, { comment: 'Сессия, справка-вызов в личном деле' }),
  mk(u.klimovich, 'vacation', 26, 39, { status: 'planned', createdById: u.klimovich }),
  mk(u.vinnichek, 'vacation', 41, 54, { status: 'planned' }),
  mk(u.shaiderova, 'business_trip', 12, 14, { substituteId: u.vinnichek }),
  mk(u.shaiderova, 'vacation', 70, 90, { status: 'planned' }),
  mk(u.karpovich, 'vacation', 55, 68, { status: 'planned' }),
  mk(u.polomar, 'vacation', 80, 93, { status: 'planned' }),
  mk(u.matorin, 'vacation', 100, 113, { status: 'planned' }),
  mk(u.kuralenya, 'vacation', 120, 133, { status: 'planned' }),
  mk(u.voronina, 'vacation', 150, 163, { status: 'planned' }),
  mk(u.klevantovich, 'vacation', 170, 183, { status: 'planned' }),
  // История: что уже прошло.
  mk(u.klimovich, 'day_off', -6, -6, { createdById: u.klimovich }),
  mk(u.klevantovich, 'duty', -9, -8, { comment: 'Донорский день и день отдыха' }),
  mk(u.shaiderova, 'business_trip', -14, -11),
  mk(u.matorin, 'absenteeism', -17, -17, {
    comment: 'Не вышел на работу, объяснительная получена',
  }),
  mk(u.karpovich, 'unpaid', -22, -20, { createdById: u.karpovich }),
  mk(u.vinnichek, 'sick', -33, -26),
  mk(u.akulich, 'social', -41, -39, { comment: 'По семейным обстоятельствам' }),
  mk(u.polomar, 'vacation', -60, -47),
  mk(u.kuralenya, 'vacation', -95, -82),
];

/** Новый идентификатор записи, созданной в демо-сессии. */
export function nextAbsenceId(): string {
  return crypto.randomUUID();
}
