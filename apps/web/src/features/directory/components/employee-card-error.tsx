import { useEffect, useMemo, useRef } from 'react';
import { AlertCircle } from 'lucide-react';
import {
  ErrorCode,
  errorMessages,
  ui,
  type Paginated,
  type Position,
  type UserCard,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';

import { useDepartmentsList, type DepartmentOption } from '../../../shared/api/departments-list.js';
import { ApiError } from '../../../shared/api-client.js';
import { profileSubordinates } from '../lib/profile-subordinates.js';

/**
 * Собирает запасную строку справочника из полной карточки сотрудника, если кэш
 * `useUsersList` ещё не успел получить нового или обновлённого сотрудника (W9-15).
 */
export function buildFallbackUserListItem(
  card: UserCard,
  departments: readonly DepartmentOption[],
  positions: readonly Position[],
): UserListItem {
  const departmentName = card.departmentId
    ? (departments.find((department) => department.id === card.departmentId)?.name ?? null)
    : null;
  const positionName = card.positionId
    ? (positions.find((position) => position.id === card.positionId)?.name ?? null)
    : null;
  return {
    id: card.id,
    displayName: card.displayName,
    status: card.status,
    avatarUrl: card.avatarUrl,
    positionName,
    departmentName,
    email: card.email,
    managerId: card.managerId,
    departmentId: card.departmentId,
    positionId: card.positionId,
  };
}

/**
 * Резолвит окружение сотрудника для карточки (W9-15): список, строку справочника
 * (с запасной сборкой из `UserCard` и однократным `refetch` при отсутствии в кэше),
 * руководителя и подчинённых.
 */
export function useResolvedEmployeePeople(
  userId: string,
  card: UserCard | undefined,
  usersQuery: {
    data: Paginated<UserListItem> | undefined;
    isFetching: boolean;
    refetch: () => Promise<unknown>;
  },
  positions: readonly Position[],
) {
  const { data: usersData, isFetching: usersFetching, refetch: refetchUsers } = usersQuery;
  const departments = useDepartmentsList();
  const items = useMemo(() => usersData?.items ?? [], [usersData]);
  const existing = items.find((u) => u.id === userId);
  const refetchedForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!card || existing || !usersData || usersFetching) return;
    if (refetchedForRef.current === userId) return;
    refetchedForRef.current = userId;
    void refetchUsers();
  }, [card, existing, usersData, usersFetching, userId, refetchUsers]);

  const listItem = useMemo(
    () => (existing || !card ? existing : buildFallbackUserListItem(card, departments, positions)),
    [existing, card, departments, positions],
  );
  const manager = card?.managerId ? items.find((u) => u.id === card.managerId) : undefined;
  const { list: subordinates, deputyIds } = useMemo(
    () => profileSubordinates({ userId, users: items, departments }),
    [items, userId, departments],
  );
  return { items, listItem, manager, subordinates, deputyIds };
}

/**
 * Экран ошибки загрузки карточки сотрудника (W9-15):
 * 404 — сотрудник не найден (без повторной попытки),
 * 403 — нет доступа к карточке,
 * остальные ошибки — общая ошибка загрузки с кнопкой «Повторить».
 */
export function EmployeeCardError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const isNotFound = error instanceof ApiError && error.status === 404;
  const isForbidden = error instanceof ApiError && error.status === 403;
  const title = isNotFound
    ? ui.employees.employeeNotFound
    : isForbidden
      ? errorMessages[ErrorCode.FORBIDDEN]
      : ui.common.loadError;

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Empty className="max-w-sm border-0">
        <EmptyMedia variant="icon">
          <AlertCircle className="size-4" />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
        </EmptyHeader>
        {!isNotFound && !isForbidden ? (
          <EmptyContent>
            <Button variant="ghost" size="sm" onClick={onRetry}>
              {ui.common.retry}
            </Button>
          </EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}
