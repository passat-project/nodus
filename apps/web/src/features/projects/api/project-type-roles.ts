import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  CreateProjectTypeRoleBody,
  ProjectTypeRole,
  ProjectTypeRoleUsageResponse,
  UpdateProjectTypeRoleBody,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { projectsKeys } from '../../../shared/api/projects-list.js';
import { customFieldsKeys } from '../../../shared/custom-fields/queries.js';

/** Ключи кэша TanStack Query для ролей типа проекта (отдельный префикс от `projectsKeys.typesAll()`). */
export const projectTypeRolesKeys = {
  all: () => projectsKeys.typeRolesAll(),
  list: (typeId: string) => [...projectsKeys.typeRolesAll(), typeId] as const,
  usage: (typeId: string, roleId: string) =>
    [...projectsKeys.typeRolesAll(), typeId, roleId, 'usage'] as const,
};

/** Список именованных ролей типа проекта. */
export function useProjectTypeRoles(typeId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: projectTypeRolesKeys.list(typeId ?? ''),
    queryFn: () =>
      api<ProjectTypeRole[]>(`/projects/types/${encodeURIComponent(typeId ?? '')}/roles`),
    enabled: Boolean(typeId) && enabled,
    staleTime: 30_000,
  });
}

/** Сводка использования роли в схемах (защита удаления, #38 п.20). */
export function useProjectTypeRoleUsage(
  typeId: string | null | undefined,
  roleId: string | null | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: projectTypeRolesKeys.usage(typeId ?? '', roleId ?? ''),
    queryFn: () =>
      api<ProjectTypeRoleUsageResponse>(
        `/projects/types/${encodeURIComponent(typeId ?? '')}/roles/${encodeURIComponent(roleId ?? '')}/usage`,
      ),
    enabled: Boolean(typeId) && Boolean(roleId) && enabled,
    staleTime: 0,
  });
}

/** Создание новой роли типа проекта (создаёт/привязывает атрибут типа `user`). */
export function useCreateProjectTypeRole(typeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProjectTypeRoleBody) =>
      api<ProjectTypeRole>(`/projects/types/${encodeURIComponent(typeId)}/roles`, {
        method: 'POST',
        body,
      }),
    onSuccess: () => {
      toast.success(ui.projects.savedDone);
      void queryClient.invalidateQueries({ queryKey: projectTypeRolesKeys.list(typeId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.typesAll() });
      void queryClient.invalidateQueries({ queryKey: customFieldsKeys.all });
    },
    onError: (error) => toastApiError(error),
  });
}

/** Обновление названия, источника по умолчанию или показа в форме у роли типа проекта. */
export function useUpdateProjectTypeRole(typeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ roleId, body }: { roleId: string; body: UpdateProjectTypeRoleBody }) =>
      api<ProjectTypeRole>(
        `/projects/types/${encodeURIComponent(typeId)}/roles/${encodeURIComponent(roleId)}`,
        {
          method: 'PATCH',
          body,
        },
      ),
    onSuccess: () => {
      toast.success(ui.projects.savedDone);
      void queryClient.invalidateQueries({ queryKey: projectTypeRolesKeys.list(typeId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.typesAll() });
      void queryClient.invalidateQueries({ queryKey: customFieldsKeys.all });
    },
    onError: (error) => toastApiError(error),
  });
}

/** Удаление роли типа проекта. */
export function useDeleteProjectTypeRole(typeId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (roleId: string) =>
      api<void>(
        `/projects/types/${encodeURIComponent(typeId)}/roles/${encodeURIComponent(roleId)}`,
        { method: 'DELETE' },
      ),
    onSuccess: () => {
      toast.success(ui.projects.savedDone);
      void queryClient.invalidateQueries({ queryKey: projectTypeRolesKeys.list(typeId) });
      void queryClient.invalidateQueries({ queryKey: projectsKeys.typesAll() });
      void queryClient.invalidateQueries({ queryKey: customFieldsKeys.all });
    },
    onError: (error) => toastApiError(error),
  });
}
