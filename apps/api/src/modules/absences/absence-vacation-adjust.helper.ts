import {
  ABSENCE_EVENTS,
  canEditAbsence,
  planVacationAdjust,
  type VacationAdjust,
} from '@nodus/contracts';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { EventBus } from '../../core/events/event-bus.js';
import type { AbsenceScope } from './absence-access.service.js';
import type { AbsenceHistoryRepository } from './absence-history.repository.js';
import { assertPeriodAndTime } from './absence-mutations.helper.js';
import type { AbsenceRecord, AbsencesRepository } from './absences.repository.js';

/** Зависимости общего хелпера сдвига отпусков (ст. 171 ТК РБ). */
export interface VacationAdjustDeps {
  absences: AbsencesRepository;
  history: AbsenceHistoryRepository;
  eventBus: EventBus;
}

/**
 * Больничный поверх отпуска (ст. 171 ТК РБ): продлить или обрезать оформленные
 * (`confirmed`) отпуска сотрудника в той же транзакции; на каждый изменённый —
 * запись в журнал и своё событие `absence.updated`.
 */
export async function adjustConfirmedVacations(
  deps: VacationAdjustDeps,
  mode: VacationAdjust | undefined,
  sick: AbsenceRecord,
  scope: AbsenceScope,
  tx: TransactionClient,
): Promise<AbsenceRecord[]> {
  if (!mode || mode === 'none' || sick.type !== 'sick') return [];
  const vacations = await deps.absences.findWindow(
    sick.startDate,
    sick.endDate ?? sick.startDate,
    { userId: sick.userId, type: 'vacation', status: 'confirmed' },
    tx,
  );
  const shifted: AbsenceRecord[] = [];
  // Сдвигаем только отпуска, которые актор вправе менять (кадры или согласующий руководитель).
  const editable = vacations.filter((vacation) => canEditAbsence(scope, vacation));
  for (const shift of planVacationAdjust(mode, sick, editable)) {
    const was = editable.find((vacation) => vacation.id === shift.id);
    const clearTime =
      was !== undefined &&
      shift.endDate !== was.startDate &&
      (was.startTime !== null || was.endTime !== null);
    if (was) {
      assertPeriodAndTime({
        ...was,
        endDate: shift.endDate,
        startTime: clearTime ? null : was.startTime,
        endTime: clearTime ? null : was.endTime,
      });
    }
    const updated = await deps.absences.update(
      shift.id,
      clearTime
        ? { endDate: shift.endDate, startTime: null, endTime: null }
        : { endDate: shift.endDate },
      tx,
    );
    await deps.history.append(
      {
        absenceId: shift.id,
        userId: updated.userId,
        actorId: scope.actorId,
        action: 'update',
        before: was,
        after: updated,
      },
      tx,
    );
    await deps.eventBus.emit(
      tx,
      ABSENCE_EVENTS.UPDATED,
      { absenceId: updated.id, userId: updated.userId },
      { actorId: scope.actorId, aggregateType: 'absence', aggregateId: updated.id },
    );
    shifted.push(updated);
  }
  return shifted;
}
