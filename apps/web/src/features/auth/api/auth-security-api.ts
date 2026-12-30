import type { ChangePasswordDto, SessionInfo } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { api, ApiError } from '../../../shared/api-client.js';
import { useAuthStore } from '../../../shared/auth-store.js';

/** Ключи TanStack Query для окна «Безопасность» (#2060). */
export const authSecurityKeys = {
  all: ['auth'] as const,
  sessions: () => ['auth', 'sessions'] as const,
};

/** Список активных сессий текущего сотрудника (`GET /auth/sessions`, #2060). */
export function useAuthSessions(enabled: boolean) {
  return useQuery({
    queryKey: authSecurityKeys.sessions(),
    queryFn: () => api<SessionInfo[]>('/auth/sessions'),
    enabled,
    staleTime: 10_000,
  });
}

/**
 * Завершение другой активной сессии (`DELETE /auth/sessions/:id`, #2060).
 * Оптимистично убирает строку из списка с откатом при ошибке (I4); `404`
 * трактуется как уже завершённая сессия.
 */
export function useRevokeAuthSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      api<void>(`/auth/sessions/${sessionId}`, { method: 'DELETE' }),

    onMutate: async (sessionId) => {
      await qc.cancelQueries({ queryKey: authSecurityKeys.sessions() });
      const previous = qc.getQueryData<SessionInfo[]>(authSecurityKeys.sessions());
      qc.setQueryData<SessionInfo[]>(authSecurityKeys.sessions(), (old) =>
        old ? old.filter((session) => session.id !== sessionId) : old,
      );
      return { previous };
    },

    onError: (error, _sessionId, context) => {
      if (error instanceof ApiError && error.status === 404) {
        toast.success(ui.auth.securitySessionRevokedToast);
        return;
      }
      if (context?.previous !== undefined) {
        qc.setQueryData(authSecurityKeys.sessions(), context.previous);
      }
      toast.error(ui.auth.securitySessionRevokeError);
    },

    onSuccess: () => {
      toast.success(ui.auth.securitySessionRevokedToast);
    },

    onSettled: () => {
      void qc.invalidateQueries({ queryKey: authSecurityKeys.sessions() });
    },
  });
}

/**
 * Смена собственного пароля (`POST /auth/change-password`, #2060).
 * Выполняется прямым вызовом `api()` без `useMutation`, чтобы открытые пароли
 * не оседали в `queryClient.getMutationCache()` на 5 минут.
 * Если на текущей сессии был включён «Режим администратора», сначала дожидаемся
 * `tryRefresh({ suppressAdminModeToast: true })` (который обновляет токен, чистит
 * чувствительный админ-кэш и переподключает WS), и только затем инвалидируем
 * список сессий без гонки со старым `adm`-JWT.
 */
export async function changeAccountPassword(
  body: ChangePasswordDto,
  qc: QueryClient,
): Promise<void> {
  await api<void>('/auth/change-password', { method: 'POST', body });
  try {
    if (useAuthStore.getState().user?.adminModeUntil) {
      await useAuthStore.getState().tryRefresh({ suppressAdminModeToast: true });
    }
  } finally {
    void qc.invalidateQueries({ queryKey: authSecurityKeys.sessions() });
  }
}
