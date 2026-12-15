import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ui, type AbsenceSettings, type UpdateAbsenceSettingsBody } from '@nodus/contracts';

import { absencesKeys } from '../../../shared/absences/absences-keys.js';
import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { invalidateNow } from '../../../shared/api/task-invalidate.js';

/** Чтение настроек напоминаний и порогов по ТК РБ (`GET /absences/settings`, #1485). */
export function useAbsenceSettings(enabled: boolean) {
  return useQuery({
    queryKey: absencesKeys.settings(),
    queryFn: () => api<AbsenceSettings>('/absences/settings'),
    enabled,
    staleTime: 60_000,
  });
}

/** Сохранение настроек напоминаний (`PATCH /absences/settings`, #1485). */
export function useUpdateAbsenceSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateAbsenceSettingsBody) =>
      api<AbsenceSettings>('/absences/settings', { method: 'PATCH', body }),
    onSuccess: (saved) => {
      queryClient.setQueryData(absencesKeys.settings(), saved);
      toast.success(ui.absences.toastSettingsSaved);
    },
    onError: (error) => {
      toastApiError(error);
    },
    onSettled: () =>
      Promise.all([
        invalidateNow(queryClient, absencesKeys.counters()),
        invalidateNow(queryClient, absencesKeys.requestsRoot()),
      ]),
  });
}
