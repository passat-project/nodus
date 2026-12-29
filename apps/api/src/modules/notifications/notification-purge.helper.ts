import type {
  TransactionClient,
  TransactionRunner,
} from '../../core/database/transaction-runner.js';
import type { NotificationsAccessRepository } from './notifications-access.repository.js';

/** Зависимости пакетной чистки уведомлений при потере доступа (AUD-011). */
export interface NotificationPurgeDeps {
  accessRepo?: NotificationsAccessRepository;
  txRunner: Pick<TransactionRunner, 'run'>;
  purgeBySourceForUsers: (
    sourceType: string,
    sourceId: string,
    userIds: string[],
  ) => Promise<number>;
  emitRead: (
    tx: TransactionClient,
    userId: string,
    sourceId: string | null,
    notificationIds: string[] | null,
    sourceType?: string,
  ) => Promise<void>;
}

/** Пакетная чистка множества источников у набора пользователей в одной транзакции (≤1 `notification.read` на пользователя). */
export async function executePurgeBySourcesForUsers(
  deps: NotificationPurgeDeps,
  sourceType: string,
  sourceIds: readonly string[],
  userIds: readonly string[],
): Promise<number> {
  if (sourceIds.length === 0 || userIds.length === 0) return 0;
  if (!deps.accessRepo) {
    let total = 0;
    for (const sourceId of sourceIds) {
      total += await deps.purgeBySourceForUsers(sourceType, sourceId, [...userIds]);
    }
    return total;
  }
  const accessRepo = deps.accessRepo;
  return deps.txRunner.run(async (tx) => {
    const affected = await accessRepo.deleteBySourcesForUsers(sourceType, sourceIds, userIds, tx);
    for (const userId of affected) await deps.emitRead(tx, userId, null, null, sourceType);
    return affected.length;
  });
}

/** Пакетная чистка множества источников у одного пользователя с одним `notification.read`. */
export async function executePurgeByUserSources(
  deps: NotificationPurgeDeps,
  sourceType: string,
  userId: string,
  sourceIds: readonly string[],
): Promise<boolean> {
  if (sourceIds.length === 0) return false;
  if (!deps.accessRepo) {
    let removed = false;
    for (const sourceId of sourceIds) {
      if ((await deps.purgeBySourceForUsers(sourceType, sourceId, [userId])) > 0) removed = true;
    }
    return removed;
  }
  const accessRepo = deps.accessRepo;
  return deps.txRunner.run(async (tx) => {
    const removed = await accessRepo.deleteByUserAndSources(sourceType, userId, sourceIds, tx);
    if (removed) await deps.emitRead(tx, userId, null, null, sourceType);
    return removed;
  });
}
