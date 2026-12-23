import type { UserListItem } from '@nodus/contracts';
import { filterWithLayoutFallback } from '@nodus/contracts';

/**
 * Кандидаты в участники нового группового чата/канала (#1013): только
 * действующие сотрудники — как в поиске людей мессенджера (#343). Уволенный
 * не должен предлагаться: сервер его всё равно отфильтрует
 * (`ConversationMembersService.add` → `filterActiveUserIds`), и выбор
 * «добавил, а в чате нет» вводит в заблуждение.
 */
export function chatParticipantCandidates(
  users: readonly UserListItem[],
  opts: { meId?: string | null; selectedIds: readonly string[]; query: string },
): UserListItem[] {
  const selected = new Set(opts.selectedIds);
  const eligible = users.filter(
    (user) => user.status === 'active' && user.id !== opts.meId && !selected.has(user.id),
  );
  // Фильтрация кандидатов по ФИО с fallback по раскладке клавиатуры.
  return filterWithLayoutFallback(eligible, opts.query, (user, query) =>
    user.displayName.toLowerCase().includes(query),
  );
}
