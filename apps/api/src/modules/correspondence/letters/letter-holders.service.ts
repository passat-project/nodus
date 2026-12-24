import { Inject, Injectable, Optional } from '@nestjs/common';
import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { EventBus } from '../../../core/events/event-bus.js';
import {
  WORKFLOW_ENGINE,
  type WorkflowEnginePort,
} from '../../workflows/ports/workflow-engine.port.js';
import { LetterHoldersRepository } from './letter-holders.repository.js';
import { LettersRepository } from './letters.repository.js';

/**
 * Пересчёт держателей «требует моего действия» у письма (#463, ADR-0026 п.2):
 * кто сейчас ждёт кнопку — чистая функция движка `WORKFLOW_ENGINE.awaiting`
 * (люди ролей кнопок-«действий» текущего статуса + ожидающие отметки сбора);
 * модуль писем только хранит результат. Идемпотентно: повторный пересчёт на
 * неизменном письме не пишет ни строки. При реальном изменении состава эмитит
 * адресное событие `correspondence.letter_holders_changed` (#465) для
 * мгновенного обновления счётчика на значке «Корреспонденция».
 */
@Injectable()
export class LetterHoldersService {
  constructor(
    private readonly letters: LettersRepository,
    private readonly holders: LetterHoldersRepository,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
    @Optional() private readonly eventBus?: EventBus,
  ) {}

  /** Пересчитать набор держателей в транзакции вызывающего. Удалённое письмо
   *  (надгробие спама) держателей не имеет — набор очищается; несуществующее
   *  письмо оставляет таблицу как есть (строк для него нет). */
  async recompute(
    tx: TransactionClient,
    letterId: string,
  ): Promise<{ added: string[]; removed: string[] }> {
    // Блокируем строку письма FOR UPDATE до чтения и замены держателей (защита от lost update и P2003).
    if (typeof this.letters.lock === 'function') {
      await this.letters.lock(tx, letterId);
    }
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) return { added: [], removed: [] };
    const awaiting =
      letter.deletedAt !== null ? [] : await this.engine.awaiting(tx, letterId, 'letter');
    const diff = await this.holders.replaceHolders(tx, letterId, awaiting);
    if (this.eventBus && (diff.added.length > 0 || diff.removed.length > 0)) {
      const audience = [...new Set([...diff.added, ...diff.removed])];
      await this.eventBus.emit(
        tx,
        CORRESPONDENCE_EVENTS.LETTER_HOLDERS_CHANGED,
        { letterId, audience },
        { aggregateType: 'letter', aggregateId: letterId },
      );
    }
    return diff;
  }
}
