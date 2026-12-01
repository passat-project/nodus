import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { CurrentAbsence, CurrentAbsences } from '@nodus/contracts';

import { absencesAvailableForModules } from '../api/absences-available.js';
import { api } from '../api-client.js';
import { useAuthStore } from '../auth-store.js';
import { useAbsenceStatusStore, type AbsenceStatusIndex } from './absence-status-store.js';
import { absencesKeys } from './absences-keys.js';

/** Статусы на сегодня одним запросом; объект по сотруднику — ради
 *  структурного сравнения кэша (неизменившиеся строки сохраняют ссылку). */
export async function fetchCurrentAbsences(): Promise<AbsenceStatusIndex> {
  const data = await api<CurrentAbsences>('/absences/current');
  const byUser: Record<string, CurrentAbsence> = {};
  for (const item of data.items) byUser[item.userId] = item;
  return { today: data.today, byUser };
}

const STALE_MS = 5 * 60_000;
/** Смена дня: значок появляется и гаснет сам, пока вкладка открыта. */
const REFETCH_MS = 15 * 60_000;

/**
 * Единственный источник статусов отсутствия на портал (#1097): держит запрос
 * `GET /absences/current` и перекладывает ответ в стор значков. Вызывается
 * один раз в оболочке; события `absence.*` инвалидируют ключ — значки у всех
 * обновляются без перезагрузки. Модуль выключен флагом — запроса нет, стор
 * пуст, значки не рисуются.
 */
export function useAbsenceStatusSync(): void {
  // Реактивная подписка на список включённых модулей: смена пользователя/флага
  // сразу включает или отключает синхронизацию статусов.
  const modules = useAuthStore((state) => state.user?.modules);
  const enabled = absencesAvailableForModules(modules);
  const { data } = useQuery({
    queryKey: absencesKeys.current(),
    queryFn: fetchCurrentAbsences,
    enabled,
    staleTime: STALE_MS,
    refetchInterval: REFETCH_MS,
  });

  useEffect(() => {
    useAbsenceStatusStore.getState().apply(enabled ? (data ?? null) : null);
  }, [data, enabled]);

  useEffect(() => () => useAbsenceStatusStore.getState().apply(null), []);
}
