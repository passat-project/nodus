import type { UserListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { NodeChip } from '@nodus/ui/components/node-chip';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { PersonCell } from '../../../shared/ui/person-cell.js';
import type { DataTableField } from '../../../shared/views/data-table.js';

/** HR-статус сотрудника (справочник, I15): работает / уволен. */
export function UserStatusChip({ status }: { status: UserListItem['status'] }) {
  const tone = status === 'active' ? 'success' : status === 'invited' ? 'warning' : 'muted';
  const label =
    status === 'active'
      ? ui.employees.statusActive
      : status === 'invited'
        ? ui.employees.statusInvited
        : ui.employees.statusDeactivated;
  return (
    <NodeChip tone={tone} className="shrink-0">
      {label}
    </NodeChip>
  );
}

/**
 * Реестр колонок списка сотрудников (ключ вида `directory.employees`): новое
 * поле = +1 запись (shared/views, шестерёнка + ручка ресайза). Руководитель
 * резолвится из того же списка (managerId → displayName).
 */
export function employeeListFields(
  byId: ReadonlyMap<string, UserListItem>,
): DataTableField<UserListItem>[] {
  return [
    {
      id: 'displayName',
      label: ui.employees.fieldEmployee,
      defaultVisible: true,
      defaultWidth: 240,
      minWidth: 160,
      maxWidth: 480,
      locked: true,
      render: (user) => (
        <>
          <PersonAvatar
            name={user.displayName}
            avatarUrl={user.avatarUrl}
            className="size-6 shrink-0"
          />
          <span className="truncate text-sm font-medium">{user.displayName}</span>
          {/* Кого сегодня нет — значок причины у имени (#1097). */}
          <AbsenceBadge userId={user.id} />
        </>
      ),
      sortValue: (user) => user.displayName,
    },
    {
      id: 'positionName',
      label: ui.employees.position,
      defaultVisible: true,
      defaultWidth: 220,
      minWidth: 120,
      render: (user) =>
        user.positionName ? (
          <span className="truncate text-sm">{user.positionName}</span>
        ) : (
          <span className="text-xs text-muted-foreground">{ui.common.notSet}</span>
        ),
      sortValue: (user) => user.positionName,
    },
    {
      id: 'departmentName',
      label: ui.employees.department,
      defaultVisible: true,
      defaultWidth: 200,
      minWidth: 120,
      render: (user) =>
        user.departmentName ? (
          <span className="truncate text-body-xs text-info/80">{user.departmentName}</span>
        ) : (
          <span className="text-xs text-muted-foreground">{ui.common.notSet}</span>
        ),
      sortValue: (user) => user.departmentName,
    },
    {
      id: 'email',
      label: ui.employees.email,
      defaultVisible: true,
      defaultWidth: 240,
      minWidth: 160,
      render: (user) => (
        <span className="truncate text-xs text-muted-foreground">{user.email}</span>
      ),
      sortValue: (user) => user.email,
    },
    {
      id: 'manager',
      label: ui.employees.fieldManager,
      defaultVisible: true,
      defaultWidth: 200,
      minWidth: 110,
      render: (user) => (
        <PersonCell
          user={user.managerId ? (byId.get(user.managerId)?.displayName ?? null) : null}
        />
      ),
      sortValue: (user) =>
        user.managerId ? (byId.get(user.managerId)?.displayName ?? null) : null,
    },
    {
      id: 'status',
      label: ui.employees.fieldStatus,
      // Статус виден по умолчанию (#723): шапка считает штат (действующих), а
      // журнал показывает и уволенных — колонка объясняет разницу, не требуя
      // лезть в настройки вида.
      defaultVisible: true,
      defaultWidth: 124,
      minWidth: 104,
      render: (user) => <UserStatusChip status={user.status} />,
      sortValue: (user) => user.status,
    },
  ];
}
