import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  ChangeUserEmailDto,
  ChangeUserEmailResponse,
  CreateInvitationDto,
  InvitationCreated,
  IssuePasswordResetResponse,
  Paginated,
  UserListItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { directoryKeys } from './directory-keys.js';

/** Админские мутации приглашений и сброса пароля (#101). Вынесены из
 *  `directory-api.ts` (I5): список сотрудников и жизненный цикл — там. */

export function useCreateInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateInvitationDto) =>
      api<InvitationCreated>('/directory/invitations', { method: 'POST', body }),
    // Ошибки разбирает диалог приглашения (#101): дубль почты — под полем,
    // тост остаётся только для неожиданных сбоев (вызывающий).
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
    },
  });
}

/** Перевыпуск: прежняя ссылка гаснет, новая отдаётся один раз. */
export function useReissueInvitation(userId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api<InvitationCreated>(`/directory/invitations/${userId}/reissue`, { method: 'POST' }),
    onError: (error) => toastApiError(error),
    onSuccess: () => toast.success(ui.employees.inviteReissueDone),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
    },
  });
}

/** Отмена: строка уходит из списка сразу (I4). */
export function useCancelInvitation(userId: string) {
  const queryClient = useQueryClient();
  const usersKey = directoryKeys.users();
  return useMutation({
    mutationFn: () => api<void>(`/directory/invitations/${userId}`, { method: 'DELETE' }),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: usersKey });
      const previous = queryClient.getQueryData<Paginated<UserListItem>>(usersKey);
      if (previous) {
        queryClient.setQueryData(usersKey, {
          ...previous,
          items: previous.items.filter((user) => user.id !== userId),
        });
      }
      return { previous };
    },
    onError: (error, _body, context) => {
      if (context?.previous) queryClient.setQueryData(usersKey, context.previous);
      toastApiError(error);
    },
    onSuccess: () => toast.success(ui.employees.inviteCancelled),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
    },
  });
}

/** Ссылка сброса пароля (24 часа): админ передаёт вручную, сессии гасит
 *  сервер событием. */
export function useIssuePasswordReset(userId: string) {
  return useMutation({
    mutationFn: () =>
      api<IssuePasswordResetResponse>(`/directory/users/${userId}/password-reset`, {
        method: 'POST',
      }),
    onError: (error) => toastApiError(error),
  });
}

/** Смена рабочей почты (логина) сотрудника в «Режиме администратора» (#2043).
 *  Обновляет карточку сотрудника в кэше сразу по ответу сервера и инвалидирует
 *  списки справочника. Ошибки валидации/уникальности разбирает диалог inline. */
export function useChangeUserEmail(userId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ChangeUserEmailDto) =>
      api<ChangeUserEmailResponse>(`/directory/users/${userId}/change-email`, {
        method: 'POST',
        body,
      }),
    onSuccess: (result) => {
      // Используем id из ответа сервера, чтобы смена карточки в полёте SMTP не загрязнила чужой кэш.
      const targetId = result.user.id;
      queryClient.setQueryData(directoryKeys.userCard(targetId), result.user);
      // При смене собственного логина обновляем email и перевыпускаем JWT с синхронизацией вкладок.
      const auth = useAuthStore.getState();
      if (auth.user?.id === targetId && result.keptCurrentSession) {
        auth.updateProfile({ email: result.newEmail });
        void auth.tryRefresh();
      }
      toast.success(ui.employees.changeEmailDoneToast);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
    },
  });
}
