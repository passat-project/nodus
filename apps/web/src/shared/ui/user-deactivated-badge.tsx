import type { UserRef, UserStatus } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Возвращает true, если ссылка/статус относится к уволенному сотруднику (#1686). */
export function isDeactivatedUser(
  userOrStatus: Pick<UserRef, 'status'> | UserStatus | null | undefined,
): boolean {
  if (!userOrStatus) return false;
  const status = typeof userOrStatus === 'string' ? userOrStatus : userOrStatus.status;
  return status === 'deactivated';
}

/**
 * Компактный единый бейдж «Уволен» (#1686, #1873): тихая плашка `h-4` (16px,
 * на одной оптической линии с аватаром и текстом, без грубой рамки, чтобы не
 * упираться в границы плотных строк графика и таблиц). Рендерится только при
 * `status === 'deactivated'`, чтобы не засорять списки активных людей.
 */
export function UserDeactivatedBadge({
  user,
  status,
  className,
}: {
  user?: Pick<UserRef, 'status'> | null;
  status?: UserStatus | null;
  className?: string;
}) {
  if (!isDeactivatedUser(status ?? user)) return null;
  return (
    <span
      data-slot="user-deactivated-badge"
      className={cn(
        'inline-flex h-4 shrink-0 items-center rounded bg-muted px-1.5 optical-center text-[10px] leading-none font-medium text-muted-foreground select-none',
        className,
      )}
    >
      {ui.employees.statusDeactivated}
    </span>
  );
}
