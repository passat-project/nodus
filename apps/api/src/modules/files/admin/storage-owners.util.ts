import type { StorageOwnerRef } from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';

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
