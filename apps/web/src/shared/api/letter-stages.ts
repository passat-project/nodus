import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query';
import type { TaskStage } from '@nodus/contracts';

import { api } from '../api-client.js';

/** Ключ кэша каталога живых стадий писем `GET /letters/stages` (#1319). */
export const letterStagesKey = ['letters', 'stages'] as const;

/** Опции запроса каталога стадий маршрутов писем со всех живых процессов. */
export function letterStagesOptions() {
  return queryOptions({
    queryKey: letterStagesKey,
    queryFn: () => api<TaskStage[]>('/letters/stages'),
    staleTime: 30_000,
  });
}

/** React Query хук каталога живых стадий писем (#1319). */
export function useLetterStages(options?: { enabled?: boolean }) {
  return useQuery({
    ...letterStagesOptions(),
    enabled: options?.enabled ?? true,
    placeholderData: keepPreviousData,
  });
}
