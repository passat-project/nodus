import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FileServersResponse } from '@nodus/contracts';

import { api } from '../../../shared/api-client.js';
import { fileServersQueryKey } from '../../../shared/desktop/file-servers-store.js';

export { fileServersQueryKey };

/**
 * Разрешённые файловые серверы (#558): читают все аутентифицированные
 * (список нужен у значения-пути), меняет право `portal.settings.manage`.
 * В долгоживущих сессиях десктоп-оболочки `refetchIntervalMs` периодически
 * обновляет подписанный 24-часовой снимок политики без ручного F5.
 */
export function useFileServersQuery(enabled = true, options?: { refetchIntervalMs?: number }) {
  return useQuery({
    queryKey: fileServersQueryKey,
    queryFn: () => api<FileServersResponse>('/settings/file-servers'),
    enabled,
    ...(options?.refetchIntervalMs
      ? {
          refetchInterval: options.refetchIntervalMs,
          refetchIntervalInBackground: true,
        }
      : {}),
  });
}

/**
 * Полная замена списка (#558): оптимистично в кэш, откат при ошибке.
 * Повторная запись того же списка — идемпотентна (PUT).
 */
export function useUpdateFileServers() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (servers: readonly string[]) =>
      api<FileServersResponse>('/settings/file-servers', {
        method: 'PUT',
        body: { servers },
      }),
    onMutate: async (servers) => {
      await queryClient.cancelQueries({ queryKey: fileServersQueryKey });
      const previous = queryClient.getQueryData<FileServersResponse>(fileServersQueryKey) ?? {
        servers: [],
        updatedAt: new Date(0).toISOString(),
      };
      queryClient.setQueryData<FileServersResponse>(fileServersQueryKey, {
        servers: [...servers],
        updatedAt: new Date().toISOString(),
        ...(previous.policySnapshot ? { policySnapshot: previous.policySnapshot } : {}),
      });
      return { previous };
    },
    onError: (_error, _servers, context) => {
      if (context?.previous) {
        queryClient.setQueryData(fileServersQueryKey, context.previous);
      }
    },
    onSuccess: (data) => {
      queryClient.setQueryData(fileServersQueryKey, data);
    },
  });
}
