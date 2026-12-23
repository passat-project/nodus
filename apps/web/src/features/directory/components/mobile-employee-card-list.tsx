import { AlertCircle, Mail, Users } from 'lucide-react';
import { ui, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { EmployeePresenceAvatar } from './employee-presence-avatar.js';
import { UserStatusChip } from '../lib/employee-fields.js';

export interface MobileEmployeeCardListProps {
  /** Отфильтрованный список сотрудников. */
  users: readonly UserListItem[];
  /** Идёт ли загрузка справочника. */
  isLoading: boolean;
  /** Ошибка загрузки справочника (W9-18). */
  isError?: boolean;
  /** Повторный запрос при ошибке загрузки (W9-18). */
  onRetry?: () => void;
  /** Открытие карточки сотрудника. */
  onOpenEmployee: (user: UserListItem) => void;
}

/**
 * Одноколоночный мобильный список карточек сотрудников (`< 768px`, #1283):
 * аватар с presence-индикатором, ФИО + значок отсутствия, должность, отдел,
 * статус (если неактивен) и быстрая ссылка на почту `mailto:`.
 */
export function MobileEmployeeCardList({
  users,
  isLoading,
  isError = false,
  onRetry,
  onOpenEmployee,
}: MobileEmployeeCardListProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5 p-3">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-20 w-full rounded-xl" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <AlertCircle className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{ui.common.loadError}</EmptyTitle>
          </EmptyHeader>
          {onRetry ? (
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

  if (users.length === 0) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Empty className="border-0">
          <EmptyMedia variant="icon">
            <Users className="size-4" />
          </EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>{ui.filters.notFound}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto px-4 pb-20">
      <div className="flex flex-col divide-y divide-border/70">
        {users.map((user) => (
          <div
            key={user.id}
            role="button"
            tabIndex={0}
            onClick={() => onOpenEmployee(user)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                onOpenEmployee(user);
              }
            }}
            className="flex min-h-16 w-full cursor-pointer items-center gap-3 py-2.5 text-left transition-colors active:bg-accent/50"
          >
            <EmployeePresenceAvatar user={user} />

            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate text-sm font-medium text-foreground">
                  {user.displayName}
                </span>
                <AbsenceBadge userId={user.id} />
                {user.status !== 'active' ? <UserStatusChip status={user.status} /> : null}
              </div>
              {user.positionName ? (
                <span className="truncate text-xs text-muted-foreground">{user.positionName}</span>
              ) : null}
              {user.departmentName ? (
                <span className="truncate text-xs text-info/80">{user.departmentName}</span>
              ) : null}
            </div>

            {user.email ? (
              <a
                href={`mailto:${user.email}`}
                aria-label={ui.mobile.card.writeEmail}
                onClick={(event) => event.stopPropagation()}
                className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                <Mail className="size-4" strokeWidth={1.75} />
              </a>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}
