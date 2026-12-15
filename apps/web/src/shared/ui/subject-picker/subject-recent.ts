import { actorTokenKey, type ActorToken } from '@nodus/contracts';

import { getCurrentUserId } from '../../lib/current-user-id.js';
import { subjectPickerRecentKey } from '../../views/list-filters-storage.js';

/** Запись недавнего выбора субъекта (LRU ≤ 8 в `localStorage` под `userId`). */
export interface RecentSubjectEntry {
  token: ActorToken;
  label: string;
}

const MAX_RECENT = 8;

/** Читает список недавних субъектов текущего пользователя. */
export function loadRecentSubjects(userId = getCurrentUserId()): RecentSubjectEntry[] {
  try {
    const raw = localStorage.getItem(subjectPickerRecentKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RecentSubjectEntry[]).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}

/** Добавляет выбранный субъект в начало LRU-списка (кроме `me`, который всегда закреплён вверху). */
export function pushRecentSubject(
  entry: RecentSubjectEntry,
  userId = getCurrentUserId(),
): RecentSubjectEntry[] {
  if (entry.token.kind === 'me') return loadRecentSubjects(userId);
  const key = actorTokenKey(entry.token);
  const prev = loadRecentSubjects(userId).filter((e) => actorTokenKey(e.token) !== key);
  const next = [entry, ...prev].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(subjectPickerRecentKey(userId), JSON.stringify(next));
  } catch {
    // Приватный режим / квота.
  }
  return next;
}
