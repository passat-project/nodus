import { Injectable } from '@nestjs/common';
import {
  isValidWorkCalendarDate,
  sortWorkCalendarDays,
  type WorkCalendarDay,
} from '@nodus/contracts';

import { PrismaService } from '../../../core/database/prisma.service.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Опорный високосный год хранения ежегодных праздников (`recurring = true`). */
export const RECURRING_ANCHOR_YEAR = 2000;

/** Сырая строка таблицы `work_calendar_days`. */
interface WorkCalendarRow {
  date: Date;
  kind: string;
  name: string | null;
  recurring: boolean;
  transferDate: Date | null;
  shortenedMinutes: number | null;
}

/** Преобразует `Date` (`@db.Date`) в строку `YYYY-MM-DD`. */
function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** Преобразует строку `YYYY-MM-DD` в UTC-полночь `Date` для `@db.Date`. */
function fromIsoDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

/** Маппит строку БД в доменный DTO `WorkCalendarDay` с опциональной подменой года для `recurring`. */
function mapRow(row: WorkCalendarRow, projectYear?: number): WorkCalendarDay | null {
  const rawIso = toIsoDate(row.date);
  const date = projectYear !== undefined ? `${projectYear}-${rawIso.slice(5, 10)}` : rawIso;
  if (projectYear !== undefined && !isValidWorkCalendarDate(date)) return null;
  return {
    date,
    kind: row.kind === 'workday' ? 'workday' : 'holiday',
    name: row.name,
    ...(row.recurring ? { recurring: true } : {}),
    transferDate: row.transferDate ? toIsoDate(row.transferDate) : null,
    shortenedMinutes: row.shortenedMinutes,
  };
}

/**
 * Репозиторий производственного календаря компании (`work_calendar_days`, #2061).
 * Ежегодные праздники хранятся под опорным годом `2000` (`recurring = true`) и
 * проецируются на любой запрошенный год/диапазон; исключения конкретного года
 * перекрывают ежегодные при совпадении даты.
 */
@Injectable()
export class WorkCalendarRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Читает все строки таблицы (используется read-портом для снимка формул). */
  async findAll(tx?: TransactionClient): Promise<WorkCalendarRow[]> {
    const db = tx ?? this.prisma;
    return db.workCalendarDay.findMany({
      orderBy: { date: 'asc' },
      select: {
        date: true,
        kind: true,
        name: true,
        recurring: true,
        transferDate: true,
        shortenedMinutes: true,
      },
    });
  }

  /** Возвращает объединённый список исключений на календарный год `year`. */
  async listYear(year: number, tx?: TransactionClient): Promise<WorkCalendarDay[]> {
    const db = tx ?? this.prisma;
    const from = fromIsoDate(`${year}-01-01`);
    const to = fromIsoDate(`${year}-12-31`);
    const rows = await db.workCalendarDay.findMany({
      where: {
        OR: [{ recurring: true }, { recurring: false, date: { gte: from, lte: to } }],
      },
      orderBy: { date: 'asc' },
      select: {
        date: true,
        kind: true,
        name: true,
        recurring: true,
        transferDate: true,
        shortenedMinutes: true,
      },
    });
    return this.projectRowsToYears(rows, [year]);
  }

  /** Возвращает объединённый список исключений на диапазон дат `fromIso..toIso`. */
  async listRange(
    fromIso: string,
    toIso: string,
    tx?: TransactionClient,
  ): Promise<WorkCalendarDay[]> {
    const db = tx ?? this.prisma;
    const from = fromIsoDate(fromIso);
    const to = fromIsoDate(toIso);
    const rows = await db.workCalendarDay.findMany({
      where: {
        OR: [{ recurring: true }, { recurring: false, date: { gte: from, lte: to } }],
      },
      orderBy: { date: 'asc' },
      select: {
        date: true,
        kind: true,
        name: true,
        recurring: true,
        transferDate: true,
        shortenedMinutes: true,
      },
    });
    const startYear = Number(fromIso.slice(0, 4));
    const endYear = Number(toIso.slice(0, 4));
    const years: number[] = [];
    for (let y = startYear; y <= endYear; y += 1) years.push(y);
    return this.projectRowsToYears(rows, years).filter((d) => d.date >= fromIso && d.date <= toIso);
  }

  /**
   * Полная замена исключений года `year` и набора ежегодных праздников внутри транзакции:
   * - строки с `recurring = true` (одиночные праздники без переноса) пишутся с опорным годом `2000`;
   * - остальные строки пишутся на конкретный год `year`.
   */
  async replaceYear(
    tx: TransactionClient,
    year: number,
    days: readonly WorkCalendarDay[],
    actorId: string,
  ): Promise<WorkCalendarDay[]> {
    const from = fromIsoDate(`${year}-01-01`);
    const to = fromIsoDate(`${year}-12-31`);

    // Не стираем ежегодные записи, которые физически не могут быть переданы в `PUT /:year`:
    // 1) `2000-02-29` при сохранении невисокосного года;
    // 2) `2000-MM-DD`, перекрытые в текущем году рабочей субботой или переносом (иначе исчезнут в других годах).
    const preserveRecurringDates: Date[] = [];
    if (!isValidWorkCalendarDate(`${year}-02-29`)) {
      preserveRecurringDates.push(fromIsoDate(`${RECURRING_ANCHOR_YEAR}-02-29`));
    }
    for (const day of days) {
      if (day.kind === 'workday' || Boolean(day.transferDate)) {
        preserveRecurringDates.push(
          fromIsoDate(`${RECURRING_ANCHOR_YEAR}-${day.date.slice(5, 10)}`),
        );
      }
    }

    await tx.workCalendarDay.deleteMany({
      where: {
        OR: [
          {
            recurring: true,
            ...(preserveRecurringDates.length > 0
              ? { date: { notIn: preserveRecurringDates } }
              : {}),
          },
          { recurring: false, date: { gte: from, lte: to } },
        ],
      },
    });

    const data: {
      date: Date;
      kind: string;
      name: string | null;
      recurring: boolean;
      transferDate: Date | null;
      shortenedMinutes: number | null;
      updatedById: string;
    }[] = [];

    const seenRecurringMmDd = new Set<string>();
    for (const day of days) {
      const isRecurring = day.recurring === true && day.kind === 'holiday' && !day.transferDate;
      if (isRecurring) {
        const mmdd = day.date.slice(5, 10);
        if (seenRecurringMmDd.has(mmdd)) continue;
        seenRecurringMmDd.add(mmdd);
        data.push({
          date: fromIsoDate(`${RECURRING_ANCHOR_YEAR}-${mmdd}`),
          kind: 'holiday',
          name: day.name?.trim() || null,
          recurring: true,
          transferDate: null,
          shortenedMinutes: day.shortenedMinutes ?? null,
          updatedById: actorId,
        });
      } else {
        data.push({
          date: fromIsoDate(day.date),
          kind: day.kind,
          name: day.name?.trim() || null,
          recurring: false,
          transferDate: day.transferDate ? fromIsoDate(day.transferDate) : null,
          shortenedMinutes: day.shortenedMinutes ?? null,
          updatedById: actorId,
        });
      }
    }

    if (data.length > 0) {
      await tx.workCalendarDay.createMany({ data });
    }
    return this.listYear(year, tx);
  }

  /** Проецирует ежегодные и конкретные строки на массив лет (конкретная дата перекрывает ежегодную). */
  private projectRowsToYears(
    rows: readonly WorkCalendarRow[],
    years: readonly number[],
  ): WorkCalendarDay[] {
    const byDate = new Map<string, WorkCalendarDay>();
    for (const row of rows) {
      if (!row.recurring) continue;
      for (const y of years) {
        const projected = mapRow(row, y);
        if (projected) byDate.set(projected.date, projected);
      }
    }
    for (const row of rows) {
      if (row.recurring) continue;
      const mapped = mapRow(row);
      if (mapped) byDate.set(mapped.date, mapped);
    }
    return sortWorkCalendarDays([...byDate.values()]);
  }
}
