import { useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  DepartmentNode,
  OrgUnitKind,
  Paginated,
  ReorderDepartmentsDto,
  UpdateUserDto,
  UserCard,
  UserListItem,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { toast } from 'sonner';

import { api } from '../../../shared/api-client.js';
import { toastApiError } from '../../../shared/api/error-toast.js';
import { rolesKeys } from '../../../shared/api/roles.js';
import { usersListKey } from '../../../shared/api/users-list.js';
import { removeDepartment, reorderDepartmentChildren } from '../lib/department-tree.js';
import { directoryKeys } from './directory-keys.js';

/**
 * Мутации действий с подразделением (#881), вынесены из общего `directory-api`
 * (I5). Удаление — оптимистичное (ветка исчезает до ответа, откат снапшотом);
 * перевод — оптимистично меняет `departmentId` в справочнике.
 */

/** Удаление подразделения с переносом: дерево вида рефечится, имена/счётчики
 *  обновляет инвалидация. */
export function useDeleteDepartment(kind: OrgUnitKind) {
  const queryClient = useQueryClient();
  const key = directoryKeys.departments(kind);
  return useMutation({
    mutationFn: (id: string) => api<void>(`/directory/departments/${id}`, { method: 'DELETE' }),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<DepartmentNode[]>(key);
      if (previous) queryClient.setQueryData(key, removeDepartment(previous, id));
      return { previous };
    },
    onError: (error, _id, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
      toastApiError(error);
    },
    onSuccess: () => {
      toast.success(ui.employees.deleteDepartmentDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
      void queryClient.invalidateQueries({ queryKey: rolesKeys.all });
    },
  });
}

/**
 * Пакетная перестановка порядка и колонок прямых детей подразделения (#1483):
 * оптимистично обновляет дерево кэша (I4) до ответа сервера, сериализует
 * быструю серию перетаскиваний через `scope` и не допускает перетирания свежей
 * мутации откатом/рефетчем более ранней (`isMutating <= 1`).
 */
export function useReorderDepartments(kind: OrgUnitKind) {
  const queryClient = useQueryClient();
  const key = directoryKeys.departments(kind);
  const mutationKey = ['directory', 'departments', 'reorder', kind] as const;
  return useMutation({
    mutationKey,
    scope: { id: `directory-departments-reorder:${kind}` },
    mutationFn: (body: ReorderDepartmentsDto) =>
      api<void>('/directory/departments/reorder', { method: 'PATCH', body }),
    onMutate: async (body) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<DepartmentNode[]>(key);
      if (previous) {
        queryClient.setQueryData(
          key,
          reorderDepartmentChildren(previous, body.parentId, body.items),
        );
      }
      return { previous };
    },
    onError: (error, _body, context) => {
      // Если в очереди уже есть более свежая перестановка, не откатываем кэш поверх неё.
      if (context?.previous && queryClient.isMutating({ mutationKey }) <= 1) {
        queryClient.setQueryData(key, context.previous);
      }
      toastApiError(error);
    },
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

/** Перевод сотрудника в подразделение и убирание из него (#881, #883): PATCH
 *  карточки; сервер снимает старую руководящую роль, пересчитывает `managerId`
 *  и отзывает access-токены. `null` — «без подразделения» (главная карточка
 *  компании); текст успеха настраивается — убирание говорит «убран», не
 *  «переведён». */
export function useTransferEmployee(options?: { successMessage?: string }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, departmentId }: { userId: string; departmentId: string | null }) =>
      api<UserCard>(`/directory/users/${userId}`, {
        method: 'PATCH',
        body: { departmentId } satisfies UpdateUserDto,
      }),
    onMutate: async ({ userId, departmentId }) => {
      await queryClient.cancelQueries({ queryKey: usersListKey });
      const previous = queryClient.getQueryData<Paginated<UserListItem>>(usersListKey);
      if (previous) {
        queryClient.setQueryData<Paginated<UserListItem>>(usersListKey, {
          ...previous,
          items: previous.items.map((user) =>
            user.id === userId ? { ...user, departmentId } : user,
          ),
        });
      }
      return { previous };
    },
    onError: (error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(usersListKey, context.previous);
      toastApiError(error);
    },
    onSuccess: () => {
      toast.success(options?.successMessage ?? ui.employees.transferEmployeeDone);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: directoryKeys.all });
      void queryClient.invalidateQueries({ queryKey: rolesKeys.all });
    },
  });
}
