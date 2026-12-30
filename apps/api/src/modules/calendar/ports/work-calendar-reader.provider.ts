import { Injectable } from '@nestjs/common';
import type { WorkCalendarDay } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { WorkCalendarRepository } from '../work-calendar/work-calendar.repository.js';
import type { WorkCalendarReader, WorkCalendarSnapshot } from './work-calendar-reader.port.js';

/**
 * Провайдер read-порта `WORK_CALENDAR_READER` (#2061, ADR-0012):
 * читает таблицу `work_calendar_days` и собирает `WorkCalendarSnapshot` для формул
 * без прямых cross-module импортов (I3).
 */
@Injectable()
export class WorkCalendarReaderProvider implements WorkCalendarReader {
  constructor(private readonly repo: WorkCalendarRepository) {}

  async snapshot(tx?: TransactionClient): Promise<WorkCalendarSnapshot> {
    const rows = await this.repo.findAll(tx);
    const recurringByMmDd = new Map<string, WorkCalendarDay>();
    const specificByDate = new Map<string, WorkCalendarDay>();

    for (const row of rows) {
      const iso = row.date.toISOString().slice(0, 10);
      const item: WorkCalendarDay = {
        date: iso,
        kind: row.kind === 'workday' ? 'workday' : 'holiday',
        name: row.name,
        ...(row.recurring ? { recurring: true } : {}),
        transferDate: row.transferDate ? row.transferDate.toISOString().slice(0, 10) : null,
        shortenedMinutes: row.shortenedMinutes,
      };
      if (row.recurring) {
        recurringByMmDd.set(iso.slice(5, 10), item);
      } else {
        specificByDate.set(iso, item);
      }
    }
    return { recurringByMmDd, specificByDate };
  }
}
