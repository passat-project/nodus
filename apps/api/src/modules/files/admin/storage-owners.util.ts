import type { StorageFilesQuery, StorageOwnerRef, StorageTrashQuery } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { StorageUsageRegistry } from '../../../core/ports/storage-usage.registry.js';
import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import { Prisma } from '../../../generated/prisma/client.js';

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
    });
  }
  return map;
}

/** SQL-сортировка реестра активных файлов в админке хранилища. */
export function fileOrderSql(sort: StorageFilesQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'totalBytes:asc':
      return Prisma.sql`fui.total_bytes ASC, fo.id ASC`;
    case 'createdAt:desc':
      return Prisma.sql`fo.created_at DESC, fo.id ASC`;
    case 'createdAt:asc':
      return Prisma.sql`fo.created_at ASC, fo.id ASC`;
    case 'name:asc':
      return Prisma.sql`lower(fo.name) ASC, fo.id ASC`;
    case 'name:desc':
      return Prisma.sql`lower(fo.name) DESC, fo.id ASC`;
    case 'totalBytes:desc':
    default:
      return Prisma.sql`fui.total_bytes DESC, fo.id ASC`;
  }
}

/** SQL-сортировка единой 30-дневной корзины в админке хранилища. */
export function trashOrderSql(sort: StorageTrashQuery['sort']): Prisma.Sql {
  switch (sort) {
    case 'deletedAt:asc':
      return Prisma.sql`fo.deleted_at ASC, fo.id ASC`;
    case 'totalBytes:desc':
      return Prisma.sql`COALESCE(fui.total_bytes, fo.size) DESC, fo.id ASC`;
    case 'deletedAt:desc':
    default:
      return Prisma.sql`fo.deleted_at DESC, fo.id ASC`;
  }
}

/**
 * SQL-предикат фильтра «Дубликаты» (`duplicatesOnly=true`, #1504):
 * два раздельных EXISTS — CAS-ветка идёт по индексу `file_objects_blob_id_idx` (без O(N²) Seq Scan),
 * legacy-ветка (`blob_id IS NULL`) использует fallback по имени и размеру.
 */
export function duplicatesOnlySql(dupConfJoin: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    (fo.blob_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM file_objects fo2
      ${dupConfJoin}
      WHERE fo2.blob_id = fo.blob_id
        AND fo2.id <> fo.id
        AND fo2.deleted_at IS NULL
        AND fo2.derived_from IS NULL
    ))
    OR (fo.blob_id IS NULL AND EXISTS (
      SELECT 1 FROM file_objects fo2
      ${dupConfJoin}
      WHERE fo2.blob_id IS NULL
        AND fo2.id <> fo.id
        AND fo2.deleted_at IS NULL
        AND fo2.derived_from IS NULL
        AND fo2.size = fo.size
        AND lower(fo2.name) = lower(fo.name)
    ))
  )`;
}

/**
 * Must-be-fresh проверка конфиденциальности корневых `rootIds` через `StorageUsageRegistry`:
 * используется анти-оракулом `freedBytes` и в `pruneOldVersions`/`cleanup/summary` для `!canViewConfidential`.
 */
export async function findConfidentialRootIds(
  usageRegistry: StorageUsageRegistry,
  rootIds: readonly string[],
  tx?: TransactionClient,
): Promise<Set<string>> {
  const res = new Set<string>();
  if (rootIds.length === 0) return res;
  const usages = await usageRegistry.inspectFileIds(rootIds, tx);
  for (const [id, rec] of usages) {
    if (rec.confidential) res.add(id);
  }
  return res;
}
