import { Inject, Injectable } from '@nestjs/common';
import {
  ABSENCE_EVENTS,
  classifyAbsenceUrgency,
  maxAbsenceReminderHorizonDays,
  mergeAbsenceSettings,
  shiftAbsenceDate,
} from '@nodus/contracts';
import { PinoLogger } from 'nestjs-pino';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { FeatureFlagService } from '../../../core/feature-flags/feature-flag.service.js';
import {
  PORTAL_SETTINGS_STORE,
  type PortalSettingsStore,
} from '../../../core/ports/portal-settings.port.js';
import { companyDate, companyTimeZone } from '../../../core/time/company-time.js';
import { AbsenceAccessService } from '../absence-access.service.js';
import { AbsenceRequestsRepository } from '../absence-requests.repository.js';

/** Размер одной пачки выборки кандидатов на утреннее напоминание. */
const REMINDER_BATCH_SIZE = 200;

/** Ключ настроек согласования и напоминаний модуля «Отсутствия» в `portal_settings`. */
const ABSENCE_SETTINGS_KEY = 'absences.settings';

/**
 * Сервис утренних напоминаний о приближающихся плановых отсутствиях (#1485):
 * сканирует заявки в статусе `planned` пачками по 200 записей, классифицирует срочность
 * по настройкам компании и идемпотентно эмитит `absence.reminder` + `absence.counters_changed`.
 */
@Injectable()
export class AbsenceRemindersService {
  constructor(
    private readonly requestsRepo: AbsenceRequestsRepository,
    private readonly access: AbsenceAccessService,
    @Inject(PORTAL_SETTINGS_STORE) private readonly settingsStore: PortalSettingsStore,
    private readonly featureFlags: FeatureFlagService,
    private readonly txRunner: TransactionRunner,
    private readonly eventBus: EventBus,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(AbsenceRemindersService.name);
  }

  /** Выполняет один проход сканирования плановых отсутствий и отправки напоминаний. */
  async sweepOnce(now: Date = new Date()): Promise<{ scanned: number; notified: number }> {
    if (!(await this.featureFlags.isEnabled('absences'))) {
      return { scanned: 0, notified: 0 };
    }

    const raw = await this.settingsStore.get(ABSENCE_SETTINGS_KEY);
    const settings = mergeAbsenceSettings(raw?.value, raw?.updatedAt.toISOString() ?? null);
    const timeZone = companyTimeZone();
    const today = companyDate(now, timeZone);
    const maxDays = maxAbsenceReminderHorizonDays(settings);
    const maxStartDate = shiftAbsenceDate(today, maxDays);

    // Справочник согласующих собираем один раз до цикла, чтобы избежать N+1 при обходе пачек.
    const approvers = await this.access.buildApproverDirectory();

    let cursorId: string | undefined;
    let scanned = 0;
    let notified = 0;
    let failed = 0;

    for (;;) {
      const batch = await this.requestsRepo.findPlannedReminderCandidates(
        maxStartDate,
        REMINDER_BATCH_SIZE,
        cursorId,
      );
      if (batch.length === 0) break;

      scanned += batch.length;
      const batchAudience = new Set<string>();

      for (const row of batch) {
        const info = classifyAbsenceUrgency(
          { type: row.type, startDate: row.startDate },
          settings,
          today,
        );
        let urgency: 'urgent' | 'normal' | null = null;
        if (info.isUrgent && row.dueReminderSentAt === null) {
          urgency = 'urgent';
        } else if (!info.isUrgent && info.inReminderWindow && row.reminderSentAt === null) {
          urgency = 'normal';
        }
        if (urgency === null) continue;

        // Исключаем самого сотрудника из recipientIds, чтобы не нарушать @@unique([eventId, userId]).
        const recipientIds = this.access.approversForUser(approvers, row.userId, row.userId);
        try {
          const claimed = await this.txRunner.run(async (tx) => {
            const ok = await this.requestsRepo.claimReminderMark(
              row.id,
              urgency,
              row.startDate,
              row.type,
              now,
              tx,
            );
            if (!ok) return false;

            await this.eventBus.emit(
              tx,
              ABSENCE_EVENTS.REMINDER,
              {
                absenceId: row.id,
                userId: row.userId,
                type: row.type,
                startDate: row.startDate,
                endDate: row.endDate,
                urgency,
                recipientIds,
                notifyEmployee: settings.notifyEmployee,
              },
              { actorId: null, aggregateType: 'absence', aggregateId: row.id },
            );
            return true;
          });

          if (claimed) {
            notified += 1;
            // Счётчики «Мои» обновляются у сотрудника при любом значении notifyEmployee.
            batchAudience.add(row.userId);
            for (const rid of recipientIds) batchAudience.add(rid);
          }
        } catch (error) {
          failed += 1;
          this.logger.warn(
            { err: error, absenceId: row.id },
            'Не удалось обработать утреннее напоминание по отсутствию',
          );
        }
      }

      // Выпускаем одно агрегированное событие обновления счётчиков на пачку, избегая WS-шторма.
      if (batchAudience.size > 0) {
        await this.txRunner.run(async (tx) => {
          await this.eventBus.emit(
            tx,
            ABSENCE_EVENTS.COUNTERS_CHANGED,
            { audience: [...batchAudience], reason: 'reminder' },
            { actorId: null, aggregateType: 'absence' },
          );
        });
      }

      if (batch.length < REMINDER_BATCH_SIZE) break;
      cursorId = batch[batch.length - 1]!.id;
    }

    if (notified > 0) {
      this.logger.info({ scanned, notified }, 'Отправлены утренние напоминания об отсутствиях');
    }
    if (failed > 0) {
      throw new Error(`Absence reminders sweep finished with ${failed} failed item(s)`);
    }

    return { scanned, notified };
  }
}
