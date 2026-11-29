import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateTaskTemplateBody,
  TaskTemplate,
  UpdateTaskTemplateBody,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { automationKeys } from '../../../shared/api/automation-keys.js';

/**
 * Шаблоны задач у типа (#436): раздел «Шаблоны» настройки типа задачи и
 * выбор шаблона в шаге «Создать задачи по шаблону». Список — живые шаблоны
 * по `sortOrder`; мутации возвращают `TaskTemplate` и инвалидируют кэш
 * (сервер — истина: `sortOrder` и `archivedAt` считает он).
 */
export const taskTemplatesOptions = (typeId: string, archived?: 'include') =>
  queryOptions({
    queryKey: automationKeys.templates(typeId, archived),
    queryFn: () => {
      const search = archived ? `?archived=${archived}` : '';
      return api<TaskTemplate[]>(`/workflows/types/${typeId}/templates${search}`);
    },
    staleTime: 60_000,
  });

export function useTaskTemplates(typeId: string, archived?: 'include') {
  return useQuery(taskTemplatesOptions(typeId, archived));
}

/** Новый шаблон — в конец списка типа. */
export function useCreateTaskTemplate(typeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskTemplateBody) =>
      api<TaskTemplate>(`/workflows/types/${typeId}/templates`, { method: 'POST', body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: automationKeys.templates(typeId) });
    },
    onError: () => toast.error(ui.common.saveError),
  });
}

/** Поля шаблона: переданные разделы заменяются, остальные не трогаются. */
export function useUpdateTaskTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; body: UpdateTaskTemplateBody }) =>
      api<TaskTemplate>(`/workflows/templates/${vars.id}`, { method: 'PATCH', body: vars.body }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: automationKeys.all });
    },
    onError: () => toast.error(ui.common.saveError),
  });
}

/** Удаление шаблона — архив (на него ссылаются кнопки и ветки схем);
 *  `archived: false` возвращает из архива. */
export function useArchiveTaskTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vars: { id: string; archived: boolean }) =>
      api<TaskTemplate>(
        `/workflows/templates/${vars.id}/${vars.archived ? 'archive' : 'restore'}`,
        {
          method: 'POST',
        },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: automationKeys.all });
    },
    onError: () => toast.error(ui.common.saveError),
  });
}
