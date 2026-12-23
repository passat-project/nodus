import { Check, Copy, Lock, MoreHorizontal, Pencil, Trash2, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Role } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';

import { useCreateRole } from '../api/role-admin.js';
import {
  rolePermissionKey,
  usePendingRolePermissions,
  useToggleRolePermission,
} from '../api/roles.js';
import { useAuthStore } from '../auth-store.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { canActorGrantPermission } from './access-model.js';
import { LockedBadge } from './access-matrix.js';
import { DeleteRoleDialog, RenameRoleDialog } from './role-dialogs.js';
import { RoleMembersPopover } from './role-members-popover.js';

/**
 * Шапка столбца роли (модель Битрикс24): название, меню «⋯» (переименовать,
 * удалить), аватары участников со счётчиком и «+» — состав роли.
 * «Администратор» — замок, без меню: роль системная и неизменяемая.
 *
 * Массовые пункты меню действуют только на права текущей вкладки и идут
 * точечными `PUT/DELETE …/permissions/:permission` — как переключатель
 * (ADR-0034, п. 2): «Закрыть» во вкладке «Автоматизации» не снимает базовые
 * права портала, «Открыть» не выдаёт все права администратора, а
 * параллельные правки двух администраторов не затираются.
 */
export function RoleColumnHeader({
  role,
  canManage,
  lockedHint,
  temporary,
  modulePermissions,
}: {
  role: Role;
  canManage: boolean;
  lockedHint?: string;
  /** Роль создаётся (id ещё временный) — править нельзя. */
  temporary: boolean;
  /** Права текущей вкладки — единственное, что трогают пункты «Открыть / Закрыть». */
  modulePermissions: readonly Permission[];
}) {
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  // Блокирует удаление только системная роль: пользовательская уходит вместе
  // с составом (назначения снимаются каскадом — ADR-0034).
  const deleteBlocked = role.isSystem ? ui.access.deleteBlockedSystem : null;
  const showMenu = canManage && !temporary;
  const actorPermissions = useAuthStore((state) => state.user?.permissions);
  const create = useCreateRole();
  const toggle = useToggleRolePermission();
  const pendingPermissions = usePendingRolePermissions();
  const hasPendingForRole = [...pendingPermissions].some((key) => key.startsWith(`${role.id}:`));
  const openable = modulePermissions.filter(
    (permission) =>
      canActorGrantPermission(actorPermissions ?? [], permission) &&
      !role.permissions.includes(permission),
  );
  const closable = modulePermissions.filter((permission) => role.permissions.includes(permission));
  const setAll = (permissions: readonly Permission[], granted: boolean) => {
    for (const permission of permissions) {
      if (pendingPermissions.has(rolePermissionKey(role.id, permission))) continue;
      toggle.mutate({ roleId: role.id, permission, granted });
    }
  };
  /** Имя копии роли с гарантией лимита ≤ 128 символов (схема контракта). */
  const copyRoleName = (() => {
    const full = ui.access.copyName(role.name);
    if (full.length <= 128) return full;
    const suffix = ui.access.copyName('');
    const maxBase = Math.max(1, 128 - suffix.length);
    return ui.access.copyName(role.name.slice(0, maxBase).trimEnd()).slice(0, 128);
  })();

  return (
    <div className="flex w-full min-w-0 flex-col items-center gap-2">
      <div className="flex w-full min-w-0 items-center justify-center gap-1">
        <span
          className="min-w-0 truncate text-body-xs font-medium"
          title={role.description ?? role.name}
        >
          {role.name}
        </span>
        {lockedHint ? <LockedBadge hint={lockedHint} /> : null}
        {showMenu ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`${ui.access.roleMenu}: ${role.name}`}
                className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/30"
              >
                <MoreHorizontal className="size-4" strokeWidth={1.75} />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72 p-1.5">
              {lockedHint ? null : (
                <>
                  <MenuEntry
                    icon={<Check className="size-4 text-success" strokeWidth={2} />}
                    title={ui.access.openAll}
                    hint={ui.access.openAllHint}
                    disabled={hasPendingForRole}
                    onSelect={() => setAll(openable, true)}
                  />
                  <MenuEntry
                    icon={<Lock className="size-4 text-danger" strokeWidth={2} />}
                    title={ui.access.closeAll}
                    hint={ui.access.closeAllHint}
                    disabled={hasPendingForRole}
                    onSelect={() => setAll(closable, false)}
                  />
                </>
              )}
              <MenuEntry
                icon={<Pencil className="size-4 text-info" strokeWidth={2} />}
                title={ui.access.renameRole}
                hint={ui.access.renameHint}
                onSelect={() => setDialog('rename')}
              />
              <MenuEntry
                icon={<Copy className="size-4 text-info" strokeWidth={2} />}
                title={ui.access.copyRole}
                hint={ui.access.copyRoleHint}
                onSelect={() =>
                  create.mutate({
                    name: copyRoleName,
                    description: role.description,
                    // Системное право `core.admin` принадлежит только «Администратору» (#1639),
                    // а прочие права копируются только если текущий актор вправе их выдавать.
                    permissions: role.permissions.filter(
                      (permission) =>
                        permission !== Permission.CORE_ADMIN &&
                        canActorGrantPermission(actorPermissions ?? [], permission),
                    ),
                  })
                }
              />
              {lockedHint ? null : (
                <MenuEntry
                  icon={<Trash2 className="size-4 text-muted-foreground" strokeWidth={2} />}
                  title={ui.access.deleteRole}
                  hint={deleteBlocked ?? ui.access.deleteHint}
                  disabled={deleteBlocked !== null}
                  onSelect={() => setDialog('delete')}
                />
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {role.preview.length > 0 ? (
                <span className="flex -space-x-1.5">
                  {role.preview.map((user) => (
                    <PersonAvatar
                      key={user.id}
                      name={user.displayName}
                      avatarUrl={user.avatarUrl}
                      className="size-6 ring-2 ring-card"
                    />
                  ))}
                </span>
              ) : (
                <Users className="size-4" strokeWidth={1.75} aria-hidden />
              )}
              <span className="tabular-nums">
                {ui.access.membersCount(role.memberCount, role.departmentCount)}
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent>
            {ui.access.membersCount(role.memberCount, role.departmentCount)}
          </TooltipContent>
        </Tooltip>
        {temporary ? null : <RoleMembersPopover role={role} canManage={canManage} />}
      </div>

      {dialog === 'rename' ? (
        <RenameRoleDialog role={role} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'delete' ? (
        <DeleteRoleDialog role={role} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  );
}

/** Пункт меню роли в грамматике Битрикса: значок, название и пояснение. */
function MenuEntry({
  icon,
  title,
  hint,
  disabled,
  onSelect,
}: {
  icon: ReactNode;
  title: string;
  hint: string;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem
      disabled={disabled}
      onSelect={onSelect}
      className="items-start gap-3 rounded-md px-2.5 py-2"
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs font-normal text-muted-foreground">{hint}</span>
      </span>
    </DropdownMenuItem>
  );
}
