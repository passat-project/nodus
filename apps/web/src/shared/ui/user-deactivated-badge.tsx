import type { UserRef, UserStatus } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';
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
 * Компактный единый бейдж «Уволен» (#1686) на примитиве `NodeChip` (`tone="muted"`,
 * как в справочнике сотрудников `UserStatusChip`). Рендерится только при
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
    <NodeChip
      tone="muted"
      data-slot="user-deactivated-badge"
      className={cn('shrink-0 px-1.5 py-0 text-[11px] leading-4', className)}
    >
      {ui.employees.statusDeactivated}
    </NodeChip>
  );
}
