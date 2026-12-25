import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';

/** Проверяет, что назначаемый ответственный за ресурс — действующий сотрудник (#1873). */
export async function assertActiveResourceOwner(
  users: UserProfileReader,
  ownerUserId: string,
  tx: TransactionClient,
): Promise<void> {
  const active = await users.filterActiveUserIds([ownerUserId], tx);
  if (!active.includes(ownerUserId)) {
    throw new DomainException(
      ErrorCode.VALIDATION_FAILED,
      'Ответственный за ресурс должен быть действующим сотрудником',
      { field: 'ownerUserId', reason: 'inactive' },
    );
  }
}
