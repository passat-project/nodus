/**
 * Хранилище read-through кэша фильтров и недавних субъектов `SubjectPicker` (#1319).
 * Все ключи привязаны к `userId` (AUD-005); при выходе (`clearSavedListFilters`)
 * полностью очищаются v1-легаси, v2-кэш `workspace` и LRU недавних `SubjectPicker`.
 */
const LEGACY_V1_PREFIX = 'nodus-list-filters-v1';
const WORKSPACE_V2_PREFIX = 'nodus-filter-workspace-v2';
const SUBJECT_RECENT_PREFIX = 'nodus-subject-recent-v1';

export function listFiltersStorageKey(userId: string | null, viewKey: string): string {
  return `${LEGACY_V1_PREFIX}:${userId ?? 'anonymous'}:${viewKey}`;
}

/** Собирает составной ключ области видимости (поверхность, проект, реестр) для localStorage. */
export function buildWorkspaceScopeKey(
  viewKey: string,
  projectId?: string,
  registryId?: string,
): string {
  return [viewKey, projectId, registryId].filter(Boolean).join('|');
}

/** Ключ read-through кэша `GET /views/workspace` для мгновенного кадра. */
export function filterWorkspaceStorageKey(userId: string | null, scopeKey: string): string {
  return `${WORKSPACE_V2_PREFIX}:${userId ?? 'anonymous'}:${scopeKey}`;
}

/** Ключ LRU-списка недавних субъектов `SubjectPicker` (≤ 8 записей). */
export function subjectPickerRecentKey(userId: string | null): string {
  return `${SUBJECT_RECENT_PREFIX}:${userId ?? 'anonymous'}`;
}

/** Удалить все локальные кэши фильтров завершившейся сессии (v1 + v2 + LRU). */
export function clearSavedListFilters(userId: string | null): void {
  try {
    const prefixes = [LEGACY_V1_PREFIX, WORKSPACE_V2_PREFIX, SUBJECT_RECENT_PREFIX];
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key) continue;
      for (const prefix of prefixes) {
        if (!key.startsWith(`${prefix}:`)) continue;
        const rest = key.slice(prefix.length + 1);
        const isLegacy = prefix === LEGACY_V1_PREFIX && !rest.includes(':');
        const matchesUser =
          (userId && (rest.startsWith(`${userId}:`) || rest === userId)) || isLegacy;
        if (matchesUser) doomed.push(key);
      }
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch {
    // localStorage недоступен (приватный режим) — сбрасывать нечего.
  }
}
