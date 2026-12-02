import { useQuery } from '@tanstack/react-query';
import type { LetterCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { lettersKeys } from './letters-keys.js';

/**
 * Счётчики раздела «Корреспонденция» (`GET /letters/counters`, #465):
 * - `actionRequired` — бейдж на значке «Корреспонденция» в левой рейке;
 * - `newIncoming` — бейдж на вкладке «Новые» (виден только канцелярии).
 *
 * Живёт в `shared/api`, чтобы `NodeRail` и `TopBar` не тянули фичу
 * корреспонденции (I6). Обновляется автоматически через `letter-invalidation.ts`
 * и мутации писем.
 */
export function useLetterCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  return useQuery({
    queryKey: lettersKeys.counters(),
    queryFn: () => api<LetterCounters>('/letters/counters'),
    enabled: authenticated,
    staleTime: 30_000,
    retry: false,
  });
}
