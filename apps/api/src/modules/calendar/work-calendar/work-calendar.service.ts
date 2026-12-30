import { Injectable } from '@nestjs/common';
import {
  CALENDAR_EVENTS,
  ErrorCode,
  WORK_CALENDAR_MAX_RANGE_DAYS,
  calendarDayCount,
  type AuthUser,
  type PutWorkCalendarYearBody,
  type WorkCalendarQuery,
  type WorkCalendarResponse,
} from '@nodus/contracts';

import { TransactionRunner } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { EventBus } from '../../../core/events/event-bus.js';
import { companyDate } from '../../../core/time/company-time.js';
import { WorkCalendarRepository } from './work-calendar.repository.js';

/** Ключ advisory-лока PostgreSQL для сериализации параллельных сохранений производственного календаря. */
const WORK_CALENDAR_LOCK_NS = 2061;

/**
 * Сервис производственного календаря компании (#2061):
 * - чтение исключений за год или диапазон дат (для Календаря, Ганта, дейтпикеров);
 * - транзакционное сохранение года с advisory-локом, outbox-событием `calendar.work_calendar_changed`
 *   для live-обновления клиентов и фонового пересчёта формул с `ВЫХОДНОЙ(...)`.
 */
@Injectable()
export class WorkCalendarService {
  constructor(
    private readonly repo: WorkCalendarRepository,
    private readonly txRunner: TransactionRunner,
    private readonly events: EventBus,
  ) {}

  /** Возвращает список исключений производственного календаря за год или диапазон `from..to`. */
  async list(query: WorkCalendarQuery): Promise<WorkCalendarResponse> {
    if (query.from && query.to) {
      const span = calendarDayCount(query.from, query.to);
      if (span > WORK_CALENDAR_MAX_RANGE_DAYS) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          `Диапазон запроса производственного календаря не может превышать ${WORK_CALENDAR_MAX_RANGE_DAYS} дней`,
        );
      }
      const days = await this.repo.listRange(query.from, query.to);
      return { days };
    }
    const year = query.year ?? Number(companyDate(new Date()).slice(0, 4));
    const days = await this.repo.listYear(year);
    return { days };
  }

  /** Полностью заменяет исключения указанного года (и ежегодные праздники) в транзакции. */
  async replaceYear(
    actor: AuthUser,
    year: number,
    body: PutWorkCalendarYearBody,
  ): Promise<WorkCalendarResponse> {
    const yearPrefix = `${year}-`;
    for (const day of body.days) {
      if (!day.date.startsWith(yearPrefix)) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          `Дата ${day.date} не относится к ${year} году`,
        );
      }
      if (day.transferDate && !day.transferDate.startsWith(yearPrefix)) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          `Парная дата переноса ${day.transferDate} не относится к ${year} году`,
        );
      }
      if (day.transferDate && day.transferDate === day.date) {
        throw new DomainException(
          ErrorCode.VALIDATION_FAILED,
          `Дата ${day.date} не может ссылаться сама на себя в переносе`,
        );
      }
    }

    const days = await this.txRunner.run(async (tx) => {
      // Сериализуем конкурентные сохранения календаря, чтобы не словить гонку при пересборке recurring.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${WORK_CALENDAR_LOCK_NS}, 0)`;
      const saved = await this.repo.replaceYear(tx, year, body.days, actor.id);
      await this.events.emit(
        tx,
        CALENDAR_EVENTS.WORK_CALENDAR_CHANGED,
        { year, actorId: actor.id },
        {
          actorId: actor.id,
          aggregateType: 'work_calendar',
        },
      );
      return saved;
    });

    return { days };
  }
}
