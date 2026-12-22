import {
  ErrorCode,
  type StorageFilesQuery,
  type StorageOwnerRef,
  type StorageSiloStats,
  type StorageTopSavedFile,
  type StorageTrashQuery,
} from '@nodus/contracts';
import type { Redis } from 'ioredis';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { StorageFileUsageRecord } from '../../../core/ports/storage-usage.port.js';
import {
  mergeStorageUsage,
  type StorageUsageRegistry,
} from '../../../core/ports/storage-usage.registry.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';
import {
  isUsageHiddenFromScope,
  normalizeStorageScope,
  type StorageVisibilityScope,
} from './storage-privacy.util.js';

const NOTIFY_THROTTLE_TTL_SEC = 24 * 3600;
const NOTIFY_KEY_PREFIX = 'nodus:storage:notify:';

/** Минимальный срез live-агрегатов SILO для сборки `StorageSiloStats`. */
export interface LiveSiloStatsShape {
  activeCount: number;
  uniqueActiveCount: number;
  activeBytes: number;
  versionsBytes: number;
  derivativesBytes: number;
  trashCount: number;
  uniqueTrashCount: number;
  trashBytes: number;
  physicalTotalBytes: number;
  uniqueBlobsCount: number;
  reclaimableTrashBytes: number;
  topSavedFiles: StorageTopSavedFile[];
}

/** Безопасный разбор числового курсора-смещения с верхним потолком (защита от 500 PG). */
export function parseSafeStorageCursor(cursor: string | undefined): number {
  if (!cursor || !/^\d{1,6}$/.test(cursor)) return 0;
  return Math.min(100_000, Number.parseInt(cursor, 10));
}

/** Заглушка владельца при отсутствии профиля в справочнике. */
export function fallbackStorageOwner(id: string): StorageOwnerRef {
  return { id, displayName: 'Сотрудник', departmentName: null, avatarUrl: null };
}

/** Гидратация владельцев файлов через read-порт `USER_PROFILE_READER` (I3/ADR-0012). */
export async function loadStorageOwners(
  userProfiles: UserProfileReader,
  userIds: readonly string[],
): Promise<Map<string, StorageOwnerRef>> {
  const unique = [...new Set(userIds)];
  const map = new Map<string, StorageOwnerRef>();
  if (unique.length === 0) return map;
  const [refs, exports] = await Promise.all([
    userProfiles.findRefs(unique),
    userProfiles.findExportProfiles(unique),
  ]);
  const deptById = new Map(exports.map((e) => [e.id, e.departmentName]));
  for (const ref of refs) {
    map.set(ref.id, {
      id: ref.id,
      displayName: ref.displayName,
      departmentName: deptById.get(ref.id) ?? null,
      avatarUrl: ref.avatarUrl,
      ...(ref.status !== undefined ? { status: ref.status } : {}),
    });
  }
  return map;
}

/** SQL-сортировка сгруппированного реестра активных физических файлов в админке хранилища. */
export function fileOrderSql(sort: StorageFilesQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'totalBytes:asc':
      return Prisma.sql`g."totalBytes" ASC, g.id ASC`;
    case 'createdAt:desc':
      return Prisma.sql`g."createdAt" DESC, g.id ASC`;
    case 'createdAt:asc':
      return Prisma.sql`g."createdAt" ASC, g.id ASC`;
    case 'name:asc':
      return Prisma.sql`lower(g.name) ASC, g.id ASC`;
    case 'name:desc':
      return Prisma.sql`lower(g.name) DESC, g.id ASC`;
    case 'totalBytes:desc':
    default:
      return Prisma.sql`g."totalBytes" DESC, g.id ASC`;
  }
}

/** SQL-сортировка сгруппированной 30-дневной корзины в админке хранилища. */
export function trashOrderSql(sort: StorageTrashQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'deletedAt:asc':
      return Prisma.sql`g."deletedAt" ASC, g.id ASC`;
    case 'totalBytes:desc':
      return Prisma.sql`g."totalBytes" DESC, g.id ASC`;
    case 'deletedAt:desc':
    default:
      return Prisma.sql`g."deletedAt" DESC, g.id ASC`;
  }
}

/**
 * Инспектирует корневые `rootIds` вместе с их дочерними дериватами (`derived_from`)
 * и схлопывает флаги (`locked`, `confidential`, `privacyDomains`) на корень (#1709).
 */
export async function inspectRootIdsWithDerived(
  db: Pick<TransactionClient, 'fileObject'>,
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  tx?: TransactionClient,
): Promise<Map<string, StorageFileUsageRecord>> {
  const unique = [...new Set(rootIds)];
  if (unique.length === 0) return new Map();

  const derived = await db.fileObject.findMany({
    where: { derivedFrom: { in: unique } },
    select: { id: true, derivedFrom: true },
  });
  const derivedToRoot = new Map<string, string>();
  for (const row of derived) {
    if (row.derivedFrom) derivedToRoot.set(row.id, row.derivedFrom);
  }
  return inspectRootIdsWithDerivedMap(usageRegistry, unique, derivedToRoot, tx);
}

/** Инспектирует корневые `rootIds` с готовой картой `derivedId -> rootId` (для сервисов без PrismaService). */
export async function inspectRootIdsWithDerivedMap(
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  derivedToRoot: ReadonlyMap<string, string>,
  tx?: TransactionClient,
): Promise<Map<string, StorageFileUsageRecord>> {
  const unique = [...new Set(rootIds)];
  const byRoot = new Map<string, StorageFileUsageRecord>();
  if (unique.length === 0) return byRoot;

  const inspectIds = [...unique, ...derivedToRoot.keys()];
  const rawUsages = await usageRegistry.inspectFileIds(inspectIds, tx);
  for (const [id, rec] of rawUsages) {
    const rootId = derivedToRoot.get(id) ?? id;
    byRoot.set(rootId, mergeStorageUsage(byRoot.get(rootId), { ...rec, fileId: rootId }));
  }
  return byRoot;
}

/** Возвращает множество скрытых корней по готовой карте `derivedId -> rootId` (#1709). */
export async function findHiddenRootIdsByDerivedMap(
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  derivedToRoot: ReadonlyMap<string, string>,
  scopeOrFlag: StorageVisibilityScope | boolean,
  tx?: TransactionClient,
): Promise<Set<string>> {
  const res = new Set<string>();
  if (rootIds.length === 0) return res;
  const scope = normalizeStorageScope(scopeOrFlag);
  const usages = await inspectRootIdsWithDerivedMap(usageRegistry, rootIds, derivedToRoot, tx);
  for (const [id, rec] of usages) {
    if (isUsageHiddenFromScope(rec, scope)) res.add(id);
  }
  return res;
}

/**
 * Must-be-fresh проверка скрытых для данного `scope` корневых `rootIds` с разворотом `derivedFrom` (#1709):
 * используется анти-оракулом `freedBytes`, в `pruneOldVersions`, `restoreFiles` и `cleanup/summary`.
 */
export async function findHiddenRootIds(
  db: Pick<TransactionClient, 'fileObject'>,
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  scopeOrFlag: StorageVisibilityScope | boolean,
  tx?: TransactionClient,
): Promise<Set<string>> {
  const res = new Set<string>();
  if (rootIds.length === 0) return res;
  const scope = normalizeStorageScope(scopeOrFlag);
  const usages = await inspectRootIdsWithDerived(db, usageRegistry, rootIds, tx);
  for (const [id, rec] of usages) {
    if (isUsageHiddenFromScope(rec, scope)) res.add(id);
  }
  return res;
}

/** Совместимая обёртка для проверки скрытых корней без права на приватные домены. */
export async function findConfidentialRootIds(
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  tx?: TransactionClient,
): Promise<Set<string>> {
  const res = new Set<string>();
  if (rootIds.length === 0) return res;
  const usages = await usageRegistry.inspectFileIds(rootIds, tx);
  for (const [id, rec] of usages) {
    if (rec.confidential || (rec.privacyDomains?.length ?? 0) > 0) res.add(id);
  }
  return res;
}

/** Собирает секцию `silo` ответа `/overview` с расчётом логического объёма и экономии CAS (#1504). */
export function buildStorageSiloStats(
  agg: LiveSiloStatsShape,
  oldVersionsCount: number,
  unusedBytes: number,
): StorageSiloStats {
  const logicalBytes = agg.activeBytes + agg.versionsBytes + agg.derivativesBytes + agg.trashBytes;
  const totalBytes = agg.physicalTotalBytes;
  const savedBytes = Math.max(0, logicalBytes - totalBytes);
  const savedPercent =
    logicalBytes > 0 ? Number(((savedBytes / logicalBytes) * 100).toFixed(1)) : 0;
  return {
    totalBytes,
    logicalBytes,
    savedBytes,
    savedPercent,
    uniqueBlobsCount: agg.uniqueBlobsCount,
    uniqueActiveCount: agg.uniqueActiveCount,
    uniqueTrashCount: agg.uniqueTrashCount,
    reclaimableTrashBytes: agg.reclaimableTrashBytes,
    activeBytes: agg.activeBytes,
    versionsBytes: agg.versionsBytes,
    derivativesBytes: agg.derivativesBytes,
    trashBytes: agg.trashBytes,
    unusedBytes,
    activeCount: agg.activeCount,
    trashCount: agg.trashCount,
    oldVersionsCount,
    topSavedFiles: agg.topSavedFiles,
  };
}

/** Проверяет 24-часовой троттлинг уведомлений через Redis или локальный fallback-кэш. */
export async function assertStorageNotifyThrottle(
  userId: string,
  actorId: string,
  redis: Redis | undefined,
  memoryThrottle: Map<string, number>,
): Promise<void> {
  let blocked: boolean;
  if (redis) {
    const ok = await redis.set(
      `${NOTIFY_KEY_PREFIX}${userId}`,
      actorId,
      'EX',
      NOTIFY_THROTTLE_TTL_SEC,
      'NX',
    );
    blocked = ok !== 'OK';
  } else {
    const prev = memoryThrottle.get(userId) ?? 0;
    blocked = Date.now() - prev < NOTIFY_THROTTLE_TTL_SEC * 1000;
    if (!blocked) memoryThrottle.set(userId, Date.now());
  }
  if (blocked) {
    throw new DomainException(
      ErrorCode.STORAGE_NOTIFY_RATE_LIMITED,
      'User was already notified within the last 24 hours',
      undefined,
      429,
    );
  }
}

/** Must-be-fresh проверка защиты официальных писем (409) и скрытых доменов приватности (403) внутри `tx` (#1709). */
export async function assertCanMutateStorageFiles(
  db: Pick<TransactionClient, 'fileObject'>,
  usageRegistry: StorageUsageRegistry,
  fileIds: readonly string[],
  scopeOrFlag: StorageVisibilityScope | boolean,
  tx?: TransactionClient,
): Promise<void> {
  const scope = normalizeStorageScope(scopeOrFlag);
  const usages = await inspectRootIdsWithDerived(db, usageRegistry, fileIds, tx);
  const protectedIds: string[] = [];
  for (const [id, rec] of usages) {
    if (rec.locked) protectedIds.push(id);
    if (isUsageHiddenFromScope(rec, scope)) {
      throw DomainException.forbidden('Confidential files cannot be modified');
    }
  }
  if (protectedIds.length > 0) {
    throw new DomainException(
      ErrorCode.STORAGE_FILE_PROTECTED,
      'Official correspondence files are protected from deletion',
      { protectedIds },
      409,
    );
  }
}
