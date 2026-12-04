import { useQuery } from '@tanstack/react-query';
import type { LetterCounters } from '@nodus/contracts';

import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { isDomainMocked } from './api-mock-config.js';
import { lettersKeys } from './letters-keys.js';

/**
 * Счётчики раздела «Корреспонденция» (`GET /letters/counters`, #465):
 * - `actionRequired` — бейдж на значке «Корреспонденция» в левой рейке;
 * - `newIncoming` — бейдж на вкладке «Новые» (виден только канцелярии).
 *
 * Живёт в `shared/api`, чтобы `NodeRail` и `TopBar` не тянули фичу
 * корреспонденции (I6). Учитывает флаг модуля `correspondence` (I10), чтобы
 * при выключенном модуле не слать лишние запросы. Обновляется автоматически
 * через `letter-invalidation.ts` и мутации писем.
 */
export function useLetterCounters() {
  const authenticated = useAuthStore((s) => Boolean(s.user));
  const modules = useAuthStore((s) => s.user?.modules);
  const enabled =
    authenticated && (isDomainMocked('letters') || Boolean(modules?.includes('correspondence')));
  return useQuery({
    queryKey: lettersKeys.counters(),
    queryFn: () => api<LetterCounters>('/letters/counters'),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}
