import { Injectable } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { LetterLock } from './letter-lock.port.js';
import { LettersRepository } from '../letters/letters.repository.js';

/** Реализация межмодульного замка письма (#1109) — тот же репозиторий, что у смены статуса. */
@Injectable()
export class LetterLockProvider implements LetterLock {
  constructor(private readonly letters: LettersRepository) {}

  lock(tx: TransactionClient, letterId: string): Promise<void> {
    return this.letters.lock(tx, letterId);
  }
}
