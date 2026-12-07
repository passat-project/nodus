import { useUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';

/**
 * Фото сотрудника по id из ЕДИНОГО кэша справочника (#726) с мгновенным
 * фолбэком на `auth-store` для текущего пользователя (#1299).
 *
 * Источник один на весь портал — `usersListKey` (`shared/api/users-list.ts`):
 * `enabled: false` читает уже загруженные данные без лишнего запроса. На
 * холодном входе после F5 (когда справочник ещё не грузился) для самого
 * текущего пользователя берёт `user.avatarUrl` из `/auth/me`.
 */
export function usePersonAvatarUrl(userId: string | null | undefined): string | null {
  // Хуки вызываются всегда (Rules of Hooks), даже когда id ещё нет.
  const { data } = useUsersList({ enabled: false });
  const authUser = useAuthStore((s) => s.user);
  if (!userId) return null;
  const fromList = data?.items.find((user) => user.id === userId);
  if (fromList) return fromList.avatarUrl ?? null;
  if (authUser?.id === userId) return authUser.avatarUrl ?? null;
  return null;
}
