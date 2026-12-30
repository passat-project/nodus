import { Injectable, Optional } from '@nestjs/common';
import type { WorkCalendarDay } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { WorkCalendarRepository } from '../work-calendar/work-calendar.repository.js';
import type { WorkCalendarReader, WorkCalendarSnapshot } from './work-calendar-reader.port.js';

/** Пустой снимок для режима отключённого модуля `calendar` (I10 → fallback по сб/вс). */
const EMPTY_SNAPSHOT: WorkCalendarSnapshot = {
  recurringByMmDd: new Map(),
  specificByDate: new Map(),
};

/**
 * Провайдер read-порта `WORK_CALENDAR_READER` (#2061, ADR-0012):
 * - читает таблицу `work_calendar_days` и собирает `WorkCalendarSnapshot` без cross-module импортов (I3);
 * - подчиняется фичефлагу `calendar` (I10): при отключённом модуле возвращает пустой снимок;
 * - кэширует снимок на время транзакции `tx` через `WeakMap` (как `FormulaMetaService`),
 *   исключая N+1 чтения внутри батч-транзакций фоновых воркеров пересчёта формул.
 */
@Injectable()
export class WorkCalendarReaderProvider implements WorkCalendarReader {
  private readonly byTransaction = new WeakMap<object, Promise<WorkCalendarSnapshot>>();

  constructor(
    private readonly repo: WorkCalendarRepository,
    @Optional() private readonly flags?: FeatureFlagService,
  ) {}

  snapshot(tx?: TransactionClient): Promise<WorkCalendarSnapshot> {
    if (tx) {
      const cached = this.byTransaction.get(tx);
      if (cached) return cached;
      const pending = this.loadSnapshot(tx).catch((error) => {
        // Не держим отклонённый промис в кэше транзакции (например, при откате SAVEPOINT).
        this.byTransaction.delete(tx);
        throw error;
      });
      this.byTransaction.set(tx, pending);
      return pending;
    }
    return this.loadSnapshot();
  }

  /** Проверяет фичефлаг `calendar` (внутри `tx` — через саму `tx`, без выхода из транзакции) и строит снимок. */
  private async loadSnapshot(tx?: TransactionClient): Promise<WorkCalendarSnapshot> {
    const enabled = await this.isModuleEnabled(tx);
    if (!enabled) return EMPTY_SNAPSHOT;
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

  private async isModuleEnabled(tx?: TransactionClient): Promise<boolean> {
    if (tx && 'featureFlag' in tx && typeof tx.featureFlag?.findUnique === 'function') {
      const row = await tx.featureFlag.findUnique({
        where: { key: 'calendar' },
        select: { enabled: true },
      });
      return row?.enabled ?? false;
    }
    return this.flags ? this.flags.isEnabled('calendar') : true;
  }
}
