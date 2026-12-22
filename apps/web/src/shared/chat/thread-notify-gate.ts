import type { QueryClient } from '@tanstack/react-query';
import type { ThreadStateList } from '@nodus/contracts';

import { useAuthStore } from '../auth-store.js';
import { currentSessionEpoch } from '../lib/session-epoch.js';
import { chatKeys } from './chat-keys.js';
import { fetchThreadStates } from './chat-queries.js';

/**
 * Гейт «наблюдатель трэда» для всплытия уведомлений (#300, канон раунда 3, W15-13):
 * ответ в трэде уведомляет только наблюдателей и @упомянутых. Сервер считает
 * получателей журнала так же (priority-resolver); попапы оболочки живут на
 * WS-message_sent (его получает весь состав беседы) — повторный фильтр здесь.
 * При смене сессии/выходе во время `fetchThreadStates` возвращается `false` (fail-closed).
 */
export async function threadNotifyAllowed(
  queryClient: QueryClient,
  meId: string | null,
  conversationId: string,
  threadRootId: string,
  mentionedUserIds: readonly string[],
): Promise<boolean> {
  if (meId === null) return false;
  if (mentionedUserIds.includes(meId)) return true;
  const key = chatKeys.threadStates(conversationId);
  const cached = queryClient.getQueryData<ThreadStateList>(key);
  if (cached) return cached.items.some((s) => s.threadRootId === threadRootId);
  const epoch = currentSessionEpoch();
  try {
    const fresh = await queryClient.fetchQuery({
      queryKey: key,
      queryFn: () => fetchThreadStates(conversationId),
      staleTime: 15_000,
    });
    if (currentSessionEpoch() !== epoch || useAuthStore.getState().user?.id !== meId) {
      return false;
    }
    return fresh.items.some((s) => s.threadRootId === threadRootId);
  } catch {
    if (currentSessionEpoch() !== epoch || useAuthStore.getState().user?.id !== meId) {
      return false;
    }
    return true;
  }
}
