import {
  ErrorCode,
  TASK_EVENTS,
  type TimeEntryChanges,
  type TimeEntryHistoryItem,
  type TimeEntryHistoryKind,
  type TimeEntryMethod,
  type TimeEntryUpdateBody,
  type UserRef,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { companyDate } from '../../../core/time/company-time.js';

/** Минимальный срез строки таблицы `events` для журнала времени (#1374). */
export interface TimeEventRow {
  id: string;
  type: string;
  actorId: string | null;
  payload: unknown;
  createdAt: Date;
}

/**
 * Проверяет, что календарная дата трудозатрат не находится в будущем
 * относительно текущего дня компании (`COMPANY_TIMEZONE`, #1374).
 */
export function assertWorkDateNotInFuture(date: string, now: Date = new Date()): void {
  const maxDate = companyDate(now);
  if (date > maxDate) {
    throw new DomainException(
      ErrorCode.TASK_TIME_DATE_IN_FUTURE,
      'Work date cannot be in the future',
      { date, maxDate },
    );
  }
}

/**
 * Вычисляет целевые поля и дифф «было → стало» при редактировании записи времени (#1374).
 * Пустой комментарий после `trim()` нормализуется к `null`.
 */
export function computeTimeEntryChanges(
  prev: { minutes: number; date: Date; comment: string | null },
  body: TimeEntryUpdateBody,
): {
  nextMinutes: number;
  nextDateStr: string;
  nextComment: string | null;
  changes: TimeEntryChanges;
  changed: boolean;
} {
  const prevDateStr = prev.date.toISOString().slice(0, 10);
  const nextMinutes = body.minutes ?? prev.minutes;
  const nextDateStr = body.date ?? prevDateStr;
  const nextComment =
    body.comment === undefined
      ? prev.comment
      : body.comment === null || body.comment.trim() === ''
        ? null
        : body.comment.trim();

  const changes: TimeEntryChanges = {};
  if (nextMinutes !== prev.minutes) {
    changes.minutes = { from: prev.minutes, to: nextMinutes };
  }
  if (nextDateStr !== prevDateStr) {
    changes.date = { from: prevDateStr, to: nextDateStr };
  }
  if (nextComment !== prev.comment) {
    changes.comment = { from: prev.comment, to: nextComment };
  }
  return {
    nextMinutes,
    nextDateStr,
    nextComment,
    changes,
    changed: Object.keys(changes).length > 0,
  };
}

/** Собирает множество ID записей времени, для которых есть события редактирования (#1374). */
export function collectEditedEntryIds(events: readonly { payload: unknown }[]): Set<string> {
  const edited = new Set<string>();
  for (const ev of events) {
    const payload = asRecord(ev.payload);
    if (typeof payload.entryId === 'string') edited.add(payload.entryId);
  }
  return edited;
}

/** Собирает все UUID сотрудников, упомянутых в событиях времени (актор + автор записи). */
export function collectTimeEventUserIds(events: readonly TimeEventRow[]): string[] {
  const ids = new Set<string>();
  for (const ev of events) {
    if (ev.actorId) ids.add(ev.actorId);
    const payload = asRecord(ev.payload);
    if (typeof payload.entryUserId === 'string') ids.add(payload.entryUserId);
    if (typeof payload.userId === 'string') ids.add(payload.userId);
  }
  return [...ids];
}

/**
 * Преобразует события `task.time_logged` и `task.time_updated` из `events`
 * в хронологическую ленту `TimeEntryHistoryItem` (#1374).
 * Корректно читает как новые события с полным payload, так и исторические записи.
 */
export function mapTimeEventsToHistory(
  events: readonly TimeEventRow[],
  refs: ReadonlyMap<string, UserRef>,
  entryIdFilter?: string,
): TimeEntryHistoryItem[] {
  const result: TimeEntryHistoryItem[] = [];
  for (const ev of events) {
    const payload = asRecord(ev.payload);
    const entryId = typeof payload.entryId === 'string' ? payload.entryId : null;
    if (!entryId) continue;
    if (entryIdFilter && entryId !== entryIdFilter) continue;

    const kind = resolveHistoryKind(ev.type, payload);
    const actorId = ev.actorId ?? (typeof payload.userId === 'string' ? payload.userId : null);
    const entryUserId =
      typeof payload.entryUserId === 'string'
        ? payload.entryUserId
        : kind === 'created'
          ? actorId
          : null;

    const rawMinutes =
      typeof payload.entryMinutes === 'number'
        ? payload.entryMinutes
        : typeof payload.minutes === 'number'
          ? Math.abs(payload.minutes)
          : null;

    const method: TimeEntryMethod | null =
      payload.method === 'manual' || payload.method === 'timer' ? payload.method : null;

    result.push({
      id: ev.id,
      entryId,
      kind,
      actor: actorId ? (refs.get(actorId) ?? null) : null,
      entryAuthor: entryUserId ? (refs.get(entryUserId) ?? null) : null,
      minutes: kind === 'updated' ? null : rawMinutes,
      date: typeof payload.date === 'string' ? payload.date : null,
      method,
      comment: typeof payload.comment === 'string' ? payload.comment : null,
      changes: kind === 'updated' ? parseChanges(payload.changes) : null,
      createdAt: ev.createdAt.toISOString(),
    });
  }
  return result;
}

/** Определяет вид записи истории по типу события и знаку дельты минут. */
function resolveHistoryKind(type: string, payload: Record<string, unknown>): TimeEntryHistoryKind {
  if (type === TASK_EVENTS.TIME_UPDATED) return 'updated';
  if (payload.deleted === true) return 'deleted';
  if (typeof payload.minutes === 'number' && payload.minutes < 0) return 'deleted';
  return 'created';
}

/** Безопасно извлекает объект диффа из JSONB-полезной нагрузки события. */
function parseChanges(raw: unknown): TimeEntryChanges | null {
  const rec = asRecord(raw);
  const out: TimeEntryChanges = {};
  const minutes = asRecord(rec.minutes);
  if (typeof minutes.from === 'number' && typeof minutes.to === 'number') {
    out.minutes = { from: minutes.from, to: minutes.to };
  }
  const date = asRecord(rec.date);
  if (typeof date.from === 'string' && typeof date.to === 'string') {
    out.date = { from: date.from, to: date.to };
  }
  const comment = asRecord(rec.comment);
  if (
    (typeof comment.from === 'string' || comment.from === null) &&
    (typeof comment.to === 'string' || comment.to === null)
  ) {
    out.comment = { from: comment.from, to: comment.to };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Приводит произвольное JSON-значение к словарю. */
function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
