import type { UserListItem } from '@nodus/contracts';

/** Разбивает текст на слова в нижнем регистре (скобки вокруг двойных фамилий учитываются как разделитель). */
function wordsOf(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .toLowerCase()
    .split(/[\s()[\]«»".,/\\-]+/)
    .filter(Boolean);
}

/**
 * Ранг релевантности совпадения для сортировки результатов поиска (#1589):
 * 0 — слово в ФИО начинается с запроса («Анна» выше «Суз-анна»);
 * 1 — вхождение внутри слова в ФИО;
 * 2 — слово в должности или подразделении начинается с запроса;
 * 3 — вхождение внутри слова в должности или подразделении.
 */
function matchRank(user: UserListItem, tokens: readonly string[]): number {
  const nameWords = wordsOf(user.displayName);
  if (tokens.some((t) => nameWords.some((w) => w.startsWith(t)))) return 0;
  const nameLower = user.displayName.toLowerCase();
  if (tokens.every((t) => nameLower.includes(t))) return 1;
  const metaWords = [...wordsOf(user.positionName), ...wordsOf(user.departmentName)];
  if (tokens.some((t) => metaWords.some((w) => w.startsWith(t)))) return 2;
  return 3;
}

/** Возвращает активных сотрудников (кроме себя), отсортированных по ФИО по алфавиту. */
export function sortActivePeople(
  users: readonly UserListItem[],
  meId: string | undefined | null,
): UserListItem[] {
  return users
    .filter((u) => u.status === 'active' && u.id !== meId)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru') || a.id.localeCompare(b.id));
}

/**
 * Подбирает и ранжирует ВСЕХ активных сотрудников для поиска в мессенджере (#1589):
 * не исключает тех, с кем уже есть личный чат — чтобы все одноимённые коллеги
 * шли единым списком по релевантности (начало слова выше вхождения внутри слова).
 */
export function filterPeopleForChat(
  users: readonly UserListItem[],
  options: {
    query: string;
    meId?: string | null;
  },
): UserListItem[] {
  const active = sortActivePeople(users, options.meId);
  const tokens = options.query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return active;

  return active
    .filter((user) => {
      const haystack = [user.displayName, user.positionName, user.departmentName]
        .filter((part): part is string => Boolean(part))
        .join(' ')
        .toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    })
    .sort(
      (a, b) =>
        matchRank(a, tokens) - matchRank(b, tokens) ||
        a.displayName.localeCompare(b.displayName, 'ru') ||
        a.id.localeCompare(b.id),
    );
}
