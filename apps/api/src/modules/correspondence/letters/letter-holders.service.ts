import { Inject, Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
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
 * неизменном письме не пишет ни строки.
 */
@Injectable()
export class LetterHoldersService {
  constructor(
    private readonly letters: LettersRepository,
    private readonly holders: LetterHoldersRepository,
    @Inject(WORKFLOW_ENGINE) private readonly engine: WorkflowEnginePort,
  ) {}

  /** Пересчитать набор держателей в транзакции вызывающего. Удалённое письмо
   *  (надгробие спама) держателей не имеет — набор очищается; несуществующее
   *  письмо оставляет таблицу как есть (строк для него нет). */
  async recompute(
    tx: TransactionClient,
    letterId: string,
  ): Promise<{ added: string[]; removed: string[] }> {
    const letter = await this.letters.findDetailById(letterId, tx);
    if (!letter) return { added: [], removed: [] };
    if (letter.deletedAt !== null) {
      return this.holders.replaceHolders(tx, letterId, []);
    }
    // Итоговые статусы кнопок-действий не имеют — awaiting честно вернёт
    // пусто, набор очистится тем же диффом.
    const awaiting = await this.engine.awaiting(tx, letterId, 'letter');
    return this.holders.replaceHolders(tx, letterId, awaiting);
  }
}
