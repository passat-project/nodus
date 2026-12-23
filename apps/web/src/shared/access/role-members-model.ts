import { filterWithLayoutFallback, type UserListItem } from '@nodus/contracts';

/** Нормализованная строка сотрудника в поповере состава роли (#1632). */
export interface MemberUserOption {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  positionName: string | null;
  email: string;
  selected: boolean;
}

/** Проверяет совпадение сотрудника с нормализованным поисковым запросом по ФИО, должности или почте. */
function matchesUserQuery(user: MemberUserOption, q: string): boolean {
  return (
    user.displayName.toLocaleLowerCase().includes(q) ||
    (user.positionName?.toLocaleLowerCase().includes(q) ?? false) ||
    user.email.toLocaleLowerCase().includes(q)
  );
}

/**
 * Собирает отсортированный список сотрудников поповера (#1632):
 * выбранные участники роли всегда идут в самом верху (включая тех, кого не было
 * в первой странице выдачи), ниже — остальные активные сотрудники из полного
 * справочника без дублей. При поиске сохраняется приоритет выбранных и
 * поддерживается автосмена раскладки клавиатуры (#1807).
 */
export function buildMemberUserGroups(
  members: readonly { id: string; displayName: string; avatarUrl: string | null }[],
  activeUsers: readonly UserListItem[],
  query: string,
): { selected: MemberUserOption[]; others: MemberUserOption[] } {
  const activeById = new Map(activeUsers.map((user) => [user.id, user]));
  const memberIds = new Set(members.map((member) => member.id));

  const allSelected: MemberUserOption[] = members
    .map((member) => {
      const full = activeById.get(member.id);
      return {
        id: member.id,
        displayName: full?.displayName ?? member.displayName,
        avatarUrl: full?.avatarUrl ?? member.avatarUrl,
        positionName: full?.positionName ?? null,
        email: full?.email ?? '',
        selected: true,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru'));

  const allOthers: MemberUserOption[] = activeUsers
    .filter((user) => !memberIds.has(user.id))
    .map((user) => ({
      id: user.id,
      displayName: user.displayName,
      avatarUrl: user.avatarUrl,
      positionName: user.positionName ?? null,
      email: user.email,
      selected: false,
    }));

  // Фильтруем единый список, чтобы при пустой выдаче fallback по раскладке сработал согласованно.
  const matched = filterWithLayoutFallback([...allSelected, ...allOthers], query, matchesUserQuery);

  return {
    selected: matched.filter((option) => option.selected),
    others: matched.filter((option) => !option.selected),
  };
}
