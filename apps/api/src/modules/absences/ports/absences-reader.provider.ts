import { Injectable } from '@nestjs/common';
import {
  Permission,
  absenceCovers,
  canSeeAbsenceDetails,
  publicAbsenceType,
  type AuthUser,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import { companyDate } from '../../../core/time/company-time.js';
import { AbsenceAccessService } from '../absence-access.service.js';
import { AbsencesRepository } from '../absences.repository.js';
import type { AbsenceInterval, AbsencesReader } from './absences-reader.port.js';

/**
 * Реализация read-порта `ABSENCES_READER` (#38 п.13, ADR-0057):
 * определяет сотрудников, отсутствующих сегодня по подтверждённым записям
 * `absences`. Плановые («по графику») отсутствия не учитываются — человек
 * считается на рабочем месте до оформления приказа.
 */
@Injectable()
export class AbsencesReaderProvider implements AbsencesReader {
  constructor(
    private readonly absences: AbsencesRepository,
    private readonly featureFlags: FeatureFlagService,
    private readonly access: AbsenceAccessService,
  ) {}

  async listWindowForUsers(
    userIds: readonly string[],
    fromDate: string,
    toDate: string,
    actor: AuthUser,
    tx?: TransactionClient,
  ): Promise<AbsenceInterval[]> {
    if (!userIds.length || !actor.permissions.includes(Permission.DIRECTORY_READ)) return [];
    if (!(await this.featureFlags.isEnabled('absences'))) return [];
    const [rows, scope] = await Promise.all([
      this.absences.findWindow(
        fromDate,
        toDate,
        { userIds, status: 'confirmed', activeUsersOnly: true },
        tx,
      ),
      this.access.scopeOf(actor),
    ]);
    return rows.map(({ userId, type, startDate, endDate, startTime, endTime }) => ({
      userId,
      type: publicAbsenceType(type, canSeeAbsenceDetails(scope, userId)),
      startDate,
      endDate,
      startTime,
      endTime,
    }));
  }

  async absentUserIdsNow(
    userIds?: readonly string[],
    tx?: TransactionClient,
    now: Date = new Date(),
  ): Promise<Set<string>> {
    if (userIds && userIds.length === 0) return new Set();
    if (!(await this.featureFlags.isEnabled('absences'))) return new Set();
    const today = companyDate(now);
    // Отсекаем плановые записи и уволенных сотрудников прямо в запросе к БД (W9-12).
    const records = await this.absences.findWindow(
      today,
      today,
      { ...(userIds ? { userIds } : {}), status: 'confirmed', activeUsersOnly: true },
      tx,
    );
    const allowed = userIds ? new Set(userIds) : null;
    const absent = new Set<string>();
    for (const record of records) {
      if (record.status !== 'confirmed') continue;
      if (allowed && !allowed.has(record.userId)) continue;
      if (absenceCovers(record, today)) {
        absent.add(record.userId);
      }
    }
    return absent;
  }
}
