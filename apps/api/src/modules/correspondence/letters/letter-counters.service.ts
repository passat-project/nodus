import { Inject, Injectable } from '@nestjs/common';
import type { AuthUser, LetterCounters } from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import {
  PROCESS_CATALOG_READER,
  type ProcessCatalogReader,
} from '../../workflows/ports/process-catalog-reader.port.js';
import { canRegisterLetters, canViewConfidential } from '../access/letter-access.js';
import { LetterCountersRepository } from './letter-counters.repository.js';
import { extractJournalStages, requiresMyActionSql } from './letter-journal-sql.js';
import { LettersExtRepository } from './letters-ext.repository.js';

/**
 * Единый источник счётчиков раздела «Корреспонденция» (#465):
 * - значок «Корреспонденция» в левой рейке (`actionRequired`);
 * - бейдж вкладки «Новые» у канцелярии (`newIncoming`).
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
  ) {}

  /** `GET /api/v1/letters/counters` — счётчики для текущего пользователя одним SQL. */
  async counters(user: AuthUser): Promise<LetterCounters> {
    const canRegister = canRegisterLetters(user);
    const viewConf = canViewConfidential(user);
    const stageFlags = await this.catalog.liveStageFlags('letter');
    const { registrarStageIds } = extractJournalStages(stageFlags);

    const incomingVisible = Prisma.join(
      this.ext.frameSql({ box: 'incoming' }, user.id, viewConf, canRegister),
      ' AND ',
    );
    const outgoingVisible = Prisma.join(
      this.ext.frameSql({ box: 'outgoing' }, user.id, viewConf, canRegister),
      ' AND ',
    );
    const actionSql = requiresMyActionSql(user.id, canRegister, registrarStageIds);

    const newCond = canRegister
      ? Prisma.sql`l.deleted_at IS NULL AND l.direction = 'incoming' AND l.registered_at IS NULL AND l.system_state <> 'closed'`
      : Prisma.sql`FALSE`;

    const buckets = await this.countersRepo.countBuckets(
      newCond,
      Prisma.sql`(${incomingVisible}) AND ${actionSql}`,
      Prisma.sql`(${outgoingVisible}) AND ${actionSql}`,
    );
    return {
      actionRequired:
        buckets.newIncoming + buckets.incomingActionRequired + buckets.outgoingActionRequired,
      newIncoming: buckets.newIncoming,
      incomingActionRequired: buckets.incomingActionRequired,
      outgoingActionRequired: buckets.outgoingActionRequired,
    };
  }
}
