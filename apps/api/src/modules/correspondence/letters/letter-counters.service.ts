import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  addUnreadBuckets,
  companyDate,
  COUNTER_THRESHOLDS,
  staleThresholdCutoff,
  workdayDeadlineCutoff,
  type AuthUser,
  type LetterCounters,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import { PROJECT_READER, type ProjectReader } from '../../projects/ports/project-reader.port.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { canRegisterLetters, canViewConfidential } from '../access/letter-access.js';
import { hiddenProjectIdsForLetterViewer } from '../access/letter-secret-project-access.js';
import { LetterCountersRepository } from './letter-counters.repository.js';
import {
  extractJournalStages,
  incomingOverdueSql,
  requiresMyActionSql,
  uuidArraySql,
} from './letter-journal-sql.js';
import { LettersExtRepository } from './letters-ext.repository.js';

/**
 * Единый источник счётчиков раздела «Корреспонденция» (#465, #1416):
 * - 4-уровневый счётчик на левой рейке (`buckets`);
 * - 4-уровневые счётчики по вкладкам «Новые / Входящие / Исходящие»;
 * - просроченные входящие по сроку ответа для исполнителя и расписавшего (`overdue`).
 *
 * Переиспользует 1:1 те же предикаты видимости (`LettersExtRepository.frameSql`)
 * и признак «требует моего действия» (`requiresMyActionSql`), что и пресет
 * `action_required` — гарантирует точное совпадение счётчика со строками списка
 * без утечки конфиденциальных писем и чужих черновиков.
 */
@Injectable()
export class LetterCountersService {
  constructor(
    private readonly countersRepo: LetterCountersRepository,
    private readonly ext: LettersExtRepository,
    @Inject(PROCESS_CATALOG_READER) private readonly catalog: ProcessCatalogReader,
    @Optional() @Inject(PROJECT_READER) private readonly projects?: ProjectReader,
  ) {}

  /** `GET /api/v1/letters/counters` — счётчики для текущего пользователя одним SQL. */
  async counters(user: AuthUser): Promise<LetterCounters> {
    const canRegister = canRegisterLetters(user);
    const viewConf = canViewConfidential(user);
    const [stageFlags, hiddenSet] = await Promise.all([
      this.catalog.liveStageFlags('letter'),
      hiddenProjectIdsForLetterViewer(user, this.projects),
    ]);
    const hiddenIds = [...hiddenSet];
    const secretProjectGate =
      hiddenIds.length > 0
        ? [Prisma.sql`(l.project_id IS NULL OR l.project_id <> ALL(${uuidArraySql(hiddenIds)}))`]
        : [];
    const { registrarStageIds, readyToSendStageIds } = extractJournalStages(stageFlags);

    const now = new Date();
    const today = companyDate(now);
    const { dateIso: soonDate } = workdayDeadlineCutoff(
      now,
      COUNTER_THRESHOLDS.LETTER_DEADLINE_SOON_HOURS,
    );
    const staleCutoff = staleThresholdCutoff(now, COUNTER_THRESHOLDS.LETTER_NEW_STALE_HOURS);

    const incomingVisible = Prisma.join(
      [
        ...this.ext.frameSql({ box: 'incoming' }, user.id, viewConf, canRegister),
        ...secretProjectGate,
      ],
      ' AND ',
    );
    const outgoingVisible = Prisma.join(
      [
        ...this.ext.frameSql({ box: 'outgoing' }, user.id, viewConf, canRegister),
        ...secretProjectGate,
      ],
      ' AND ',
    );
    const actionSql = requiresMyActionSql(user.id, canRegister, registrarStageIds);

    const newCond = canRegister
      ? Prisma.join(
          [
            Prisma.sql`l.deleted_at IS NULL AND l.direction = 'incoming' AND l.registered_at IS NULL AND l.system_state <> 'closed'`,
            ...secretProjectGate,
          ],
          ' AND ',
        )
      : Prisma.sql`FALSE`;
    const newImportantCond = canRegister
      ? Prisma.sql`(${newCond}) AND l.received_at <= ${staleCutoff}`
      : Prisma.sql`FALSE`;

    const incomingActionCond = Prisma.sql`(${incomingVisible}) AND ${actionSql}`;
    // Красный по сроку ответа: исполнитель и расписавший (в т.ч. на стадии «В работе»).
    // Бессрочные письма (`response_deadline IS NULL`) красными не бывают.
    const incomingImportantCond = Prisma.sql`
      (${incomingVisible})
      AND l.system_state NOT IN ('done', 'closed')
      AND l.response_deadline IS NOT NULL
      AND l.response_deadline <= ${soonDate}::date
      AND (l.executor_id = ${user.id}::uuid OR l.resolver_id = ${user.id}::uuid)
    `;
    const incomingOverdueCond = Prisma.sql`(${incomingVisible}) AND ${incomingOverdueSql(user.id, today)}`;
    const participantUnseenSql = Prisma.sql`
      l.system_state <> 'closed'
      AND EXISTS (
        SELECT 1 FROM letter_participants lp
        WHERE lp.letter_id = l.id
          AND lp.user_id = ${user.id}::uuid
          AND lp.role IN ('participant', 'observer')
      )
      AND NOT EXISTS (
        SELECT 1 FROM letter_views lv
        WHERE lv.letter_id = l.id
          AND lv.user_id = ${user.id}::uuid
          AND lv.viewed_at >= l.updated_at
      )
    `;
    const incomingQuietCond = Prisma.sql`
      (${incomingVisible})
      AND ${participantUnseenSql}
      AND NOT (${incomingImportantCond})
      AND NOT (${incomingActionCond})
    `;

    const outgoingActionCond = Prisma.sql`(${outgoingVisible}) AND ${actionSql}`;
    // Очередь канцелярии «Готово к отправке» краснеет через сутки без отправки.
    const outgoingImportantCond =
      canRegister && readyToSendStageIds.length > 0
        ? Prisma.sql`
            (${outgoingVisible})
            AND l.stage_id = ANY(${uuidArraySql(readyToSendStageIds)})
            AND l.state_changed_at <= ${staleCutoff}
          `
        : Prisma.sql`FALSE`;
    const outgoingQuietCond = Prisma.sql`
      (${outgoingVisible})
      AND ${participantUnseenSql}
      AND NOT (${outgoingImportantCond})
      AND NOT (${outgoingActionCond})
    `;

    const summary = await this.countersRepo.countSummary({
      newCond,
      newImportantCond,
      incomingActionCond,
      incomingImportantCond,
      incomingQuietCond,
      incomingOverdueCond,
      outgoingActionCond,
      outgoingImportantCond,
      outgoingQuietCond,
    });

    const buckets = addUnreadBuckets(
      addUnreadBuckets(summary.newBuckets, summary.incomingBuckets),
      summary.outgoingBuckets,
    );

    return {
      actionRequired:
        summary.newIncoming + summary.incomingActionRequired + summary.outgoingActionRequired,
      newIncoming: summary.newIncoming,
      incomingActionRequired: summary.incomingActionRequired,
      outgoingActionRequired: summary.outgoingActionRequired,
      overdue: summary.overdue,
      buckets,
      newBuckets: summary.newBuckets,
      incomingBuckets: summary.incomingBuckets,
      outgoingBuckets: summary.outgoingBuckets,
    };
  }
}
