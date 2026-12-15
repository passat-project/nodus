import {
  ErrorCode,
  RESOURCE_BOOKING_LIMITS,
  isFieldFormSlot,
  type AttributeForm,
  type CustomFieldValue,
  type ResourceBookingConflict,
  type ResourceBookingSuggestedSlot,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';

/** Элемент для жадной переупаковки интервалов по дорожкам `0..k-1`. */
export interface IntervalSlotInput {
  id: string;
  startsAt: Date;
  endsAt: Date | null;
}

/**
 * Жадная раскладка полуоткрытых интервалов `[startsAt, endsAt ?? +∞)` по минимальному числу дорожек.
 * Возвращает назначения `{ id, slotIndex }` и минимально необходимое количество дорожек `requiredLanes`.
 */
export function repackIntervals(items: readonly IntervalSlotInput[]): {
  requiredLanes: number;
  assignments: Array<{ id: string; slotIndex: number }>;
} {
  const sorted = [...items].sort(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id),
  );
  const laneEnds: number[] = [];
  const assignments: Array<{ id: string; slotIndex: number }> = [];

  for (const item of sorted) {
    const startMs = item.startsAt.getTime();
    const endMs = item.endsAt ? item.endsAt.getTime() : Number.POSITIVE_INFINITY;
    let chosen = -1;
    for (let i = 0; i < laneEnds.length; i += 1) {
      if (laneEnds[i]! <= startMs) {
        chosen = i;
        break;
      }
    }
    if (chosen === -1) {
      chosen = laneEnds.length;
      laneEnds.push(endMs);
    } else {
      laneEnds[chosen] = endMs;
    }
    assignments.push({ id: item.id, slotIndex: chosen });
  }
  return { requiredLanes: laneEnds.length, assignments };
}

/** Проверяет пересечение двух полуоткрытых интервалов `[s1, e1)` и `[s2, e2)` (null = +∞). */
export function datesOverlap(s1: Date, e1: Date | null, s2: Date, e2: Date | null): boolean {
  const a1 = s1.getTime();
  const b1 = e1 ? e1.getTime() : Number.POSITIVE_INFINITY;
  const a2 = s2.getTime();
  const b2 = e2 ? e2.getTime() : Number.POSITIVE_INFINITY;
  return a1 < b2 && a2 < b1;
}

/** Находит минимальный свободный `slotIndex ∈ [0, quantity - 1]` среди занятых слотов. */
export function findFirstFreeSlot(quantity: number, usedSlots: ReadonlySet<number>): number | null {
  for (let slot = 0; slot < quantity; slot += 1) {
    if (!usedSlots.has(slot)) return slot;
  }
  return null;
}

/**
 * Проверяет, что ошибка Prisma 7 / `@prisma/adapter-pg` вызвана нарушением PostgreSQL
 * `EXCLUDE USING gist` (SQLSTATE `23P01`, exclusion_violation, Р3).
 */
export function isExclusionViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as {
    code?: unknown;
    meta?: {
      code?: unknown;
      driverAdapterError?: {
        cause?: { originalCode?: unknown; kind?: unknown };
      };
    };
  };
  const codes = [e.code, e.meta?.code, e.meta?.driverAdapterError?.cause?.originalCode];
  return codes.some((code) => code === '23P01');
}

/**
 * Проверяет обязательные слоты формы бронирования типа ресурса (`state === 'required'`, Р3).
 * При отсутствии значения бросает `422 CUSTOM_FIELD_REQUIRED` с `details.fieldId`.
 */
export function assertRequiredFormSlots(
  form: AttributeForm,
  values: Readonly<Record<string, CustomFieldValue>>,
): void {
  for (const element of form.fields) {
    if (!isFieldFormSlot(element) || element.state !== 'required') continue;
    const val = values[element.fieldId];
    const empty =
      val === undefined ||
      val === null ||
      (typeof val === 'string' && val.trim().length === 0) ||
      (Array.isArray(val) && val.length === 0);
    if (empty) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_REQUIRED,
        'Заполните обязательное поле формы бронирования',
        { fieldId: element.fieldId },
      );
    }
  }
}

/** Константы окна подбора альтернативных слотов (08:00–20:00 `Europe/Minsk` = UTC+3, шаг 30 мин). */
const MINSK_OFFSET_MS = 3 * 60 * 60 * 1000;
const STEP_MS = 30 * 60 * 1000;
const DAY_START_HOUR = 8;
const DAY_END_HOUR = 20;

/** Занятость одного ресурса для подбора свободных окон. */
export interface BusyInterval {
  startsAt: Date;
  endsAt: Date | null;
  slotIndex: number;
}

/** Проверяет, есть ли свободный слот у ресурса на `[start, end)`. */
function hasFreeSlotInWindow(
  quantity: number,
  busy: readonly BusyInterval[],
  start: Date,
  end: Date,
): boolean {
  const used = new Set<number>();
  for (const b of busy) {
    if (datesOverlap(b.startsAt, b.endsAt, start, end)) used.add(b.slotIndex);
  }
  return findFirstFreeSlot(quantity, used) !== null;
}

/**
 * Подбирает до 3 ближайших свободных окон той же длительности в рабочие часы 08:00–20:00
 * `Europe/Minsk` (в тот же день и до +3 дней вперёд), с учётом связанного ресурса при парной броне.
 */
export function computeSuggestedSlots(input: {
  startsAt: Date;
  endsAt: Date | null;
  candidates: ReadonlyArray<{
    id: string;
    name: string;
    quantity: number;
    busy: readonly BusyInterval[];
  }>;
  linkedCandidates?: ReadonlyArray<{ id: string; quantity: number; busy: readonly BusyInterval[] }>;
  limit?: number;
}): ResourceBookingSuggestedSlot[] {
  if (!input.endsAt || input.candidates.length === 0) return [];
  const durationMs = input.endsAt.getTime() - input.startsAt.getTime();
  if (durationMs <= 0 || durationMs > 12 * 60 * 60 * 1000) return [];

  const maxResults = input.limit ?? 3;
  const results: ResourceBookingSuggestedSlot[] = [];

  // Вычисляем начало календарного дня в Europe/Minsk (UTC+3).
  const minskMs = input.startsAt.getTime() + MINSK_OFFSET_MS;
  const dayStartUtcMs = Math.floor(minskMs / 86_400_000) * 86_400_000 - MINSK_OFFSET_MS;
  const searchFromMs = Math.max(input.startsAt.getTime(), Date.now());

  for (let dayOffset = 0; dayOffset <= 3 && results.length < maxResults; dayOffset += 1) {
    const windowOpen = dayStartUtcMs + dayOffset * 86_400_000 + DAY_START_HOUR * 3_600_000;
    const windowClose = dayStartUtcMs + dayOffset * 86_400_000 + DAY_END_HOUR * 3_600_000;
    for (let cursor = windowOpen; cursor + durationMs <= windowClose; cursor += STEP_MS) {
      if (cursor < searchFromMs) continue;
      const s = new Date(cursor);
      const e = new Date(cursor + durationMs);
      const freeCandidate = input.candidates.find((c) =>
        hasFreeSlotInWindow(c.quantity, c.busy, s, e),
      );
      if (!freeCandidate) continue;
      if (input.linkedCandidates && input.linkedCandidates.length > 0) {
        const freeLinked = input.linkedCandidates.find((lc) =>
          hasFreeSlotInWindow(lc.quantity, lc.busy, s, e),
        );
        if (!freeLinked) continue;
      }
      results.push({
        startsAt: s.toISOString(),
        endsAt: e.toISOString(),
        resourceId: freeCandidate.id,
        resourceName: freeCandidate.name,
      });
      if (results.length >= maxResults) break;
    }
  }
  return results;
}

/** Внутренний сигнал отката транзакции при занятости слота (до сбора `conflicts` вне tx). */
export class BookingSlotConflictSignal extends Error {
  constructor(
    public readonly conflictStartsAt: Date,
    public readonly conflictEndsAt: Date | null,
    public readonly candidateIds: string[],
    public readonly linkedIds: string[],
  ) {
    super('booking_slot_conflict');
  }
}

/** Валидирует окно дат `[from, to]` списка бронирований и возвращает границы `Date`. */
export function assertBookingListWindow(fromIso: string, toIso: string): { from: Date; to: Date } {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  if (to <= from) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Параметр to должен быть позже from');
  }
  const maxMs = RESOURCE_BOOKING_LIMITS.maxWindowDays * 86_400_000;
  if (to.getTime() - from.getTime() > maxMs) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Слишком широкий период выборки');
  }
  return { from, to };
}

/** Ошибка доменного конфликта с деталями конфликтующих броней и подсказками. */
export function bookingConflictException(
  conflicts: ResourceBookingConflict[],
  suggestedSlots: ResourceBookingSuggestedSlot[],
  skippedDates?: string[],
): DomainException {
  return new DomainException(
    ErrorCode.RESOURCE_BOOKING_CONFLICT,
    'Выбранное время уже занято другим бронированием',
    {
      conflicts,
      suggestedSlots,
      ...(skippedDates ? { skippedDates } : {}),
    },
  );
}
