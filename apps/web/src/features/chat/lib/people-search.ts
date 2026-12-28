import type { UserListItem } from '@nodus/contracts';
import { getLayoutFallbackQuery } from '@nodus/contracts';

/** Разбивает текст на слова в нижнем регистре с нормализацией `ё → е` (скобки вокруг двойных фамилий — разделитель). */
function wordsOf(value: string | null | undefined): string[] {
  if (!value) return [];
  return value
    .toLowerCase()
    .replaceAll('ё', 'е')
    .split(/[\s()[\]«»".,/\\-]+/)
    .filter(Boolean);
}

/**
 * Ранг релевантности совпадения для сортировки результатов поиска (#1589, #1964):
 * 0 — слово в ФИО начинается с запроса («Анна» выше «Суз-анна»);
 * 1 — вхождение внутри слова в ФИО;
 * 2 — слово в должности или подразделении начинается с запроса;
 * 3 — вхождение внутри слова в должности или подразделении.
 */
function matchRank(user: UserListItem, tokens: readonly string[]): number {
  const nameWords = wordsOf(user.displayName);
  if (tokens.some((t) => nameWords.some((w) => w.startsWith(t)))) return 0;
  const nameLower = user.displayName.toLowerCase().replaceAll('ё', 'е');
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

/** Фильтрует и ранжирует активных сотрудников по токенному набору. */
function matchPeopleByTokens(
  active: readonly UserListItem[],
  tokens: readonly string[],
): UserListItem[] {
  return active
    .filter((user) => {
      const haystack = [user.displayName, user.positionName, user.departmentName]
        .filter((part): part is string => Boolean(part))
        .join(' ')
        .toLowerCase()
        .replaceAll('ё', 'е');
      return tokens.every((token) => haystack.includes(token));
    })
    .sort(
      (a, b) =>
        matchRank(a, tokens) - matchRank(b, tokens) ||
        a.displayName.localeCompare(b.displayName, 'ru') ||
        a.id.localeCompare(b.id),
    );
}

/**
 * Подбирает и ранжирует ВСЕХ активных сотрудников для поиска в мессенджере (#1589):
 * не исключает тех, с кем уже есть личный чат — чтобы все одноимённые коллеги
 * шли единым списком по релевантности (начало слова выше вхождения внутри слова).
 * При пустой прямой выдаче выполняет fallback на переключённую раскладку клавиатуры.
 */
export function filterPeopleForChat(
  users: readonly UserListItem[],
  options: {
    query: string;
    meId?: string | null;
  },
): UserListItem[] {
  const active = sortActivePeople(users, options.meId);
  const trimmed = options.query.trim();
  const tokens = trimmed.toLowerCase().replaceAll('ё', 'е').split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return active;

  const direct = matchPeopleByTokens(active, tokens);
  if (direct.length > 0) return direct;

  const fallback = getLayoutFallbackQuery(trimmed);
  if (!fallback) return direct;

  const fallbackTokens = fallback.toLowerCase().replaceAll('ё', 'е').split(/\s+/).filter(Boolean);
  return fallbackTokens.length > 0 ? matchPeopleByTokens(active, fallbackTokens) : direct;
}
