import { z } from 'zod';
import { actorTokenKey, actorTokenSchema, type ActorToken } from '@nodus/contracts';

import { getCurrentUserId } from '../../lib/current-user-id.js';
import { subjectPickerRecentKey } from '../../views/list-filters-storage.js';

/** Запись недавнего выбора субъекта (LRU ≤ 8 в `localStorage` под `userId`). */
export interface RecentSubjectEntry {
  token: ActorToken;
  label: string;
}

const MAX_RECENT = 8;

/** Схема валидации записей LRU из `localStorage` (защита от повреждённых данных, W16-30). */
const recentSubjectEntrySchema = z.object({
  token: actorTokenSchema,
  label: z.string().min(1).max(200),
});

/** Читает список недавних субъектов текущего пользователя, отбрасывая битые записи. */
export function loadRecentSubjects(userId = getCurrentUserId()): RecentSubjectEntry[] {
  try {
    const raw = localStorage.getItem(subjectPickerRecentKey(userId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: RecentSubjectEntry[] = [];
    for (const item of parsed) {
      const checked = recentSubjectEntrySchema.safeParse(item);
      if (checked.success) {
        valid.push(checked.data);
        if (valid.length >= MAX_RECENT) break;
      }
    }
    return valid;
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
