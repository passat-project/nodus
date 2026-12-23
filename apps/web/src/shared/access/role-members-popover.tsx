import { Plus, Search } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { Role } from '@nodus/contracts';
import { Permission, filterWithLayoutFallback, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { Input } from '@nodus/ui/components/input';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  roleMemberKey,
  usePendingRoleMembers,
  usePrefetchRoleMembers,
  useRoleMembers,
  useToggleRoleMember,
} from '../api/role-admin.js';
import { flattenDepartments, useDepartmentTreeManagement } from '../api/departments-list.js';
import { useActiveUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { withoutPatronymic } from '../lib/format.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../ui/segmented-control.js';
import { isLockedRole } from './access-model.js';
import { buildMemberUserGroups, type MemberUserOption } from './role-members-model.js';

type Tab = 'users' | 'departments';

/**
 * Состав роли (модель Битрикс24 «Сотрудники и отделы», #379, #1632): поповер у кнопки
 * «+» в шапке столбца. Полный справочник активных сотрудников (без обрезки до 30) и
 * подразделения; отмеченные участники всегда выводятся в самом верху списка, клик
 * добавляет/убирает мгновенно (оптимистично). У «Администратора» вкладки подразделений
 * нет: его состав — только конкретные сотрудники (ADR-0034, п. 5), а править его может
 * только действующий администратор (#1639).
 */
export function RoleMembersPopover({ role, canManage }: { role: Role; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('users');
  const [text, setText] = useState('');
  const lockedRole = isLockedRole(role);
  const departmentsAllowed = !lockedRole;
  const activeTab: Tab = departmentsAllowed ? tab : 'users';
  const isCoreAdmin = useAuthStore(
    (state) => state.user?.permissions.includes(Permission.CORE_ADMIN) ?? false,
  );
  const canEdit = canManage && (!lockedRole || isCoreAdmin);
  const members = useRoleMembers(role.id, open);
  const prefetch = usePrefetchRoleMembers();
  const people = useActiveUsersList({ enabled: open && activeTab === 'users' });
  const tree = useDepartmentTreeManagement();
  const toggle = useToggleRoleMember();
  const pendingMembers = usePendingRoleMembers(role.id);

  const memberUsersList = useMemo(() => members.data?.users ?? [], [members.data?.users]);
  const activeUsersList = useMemo(() => people.data?.items ?? [], [people.data?.items]);
  const memberDepartments = useMemo(
    () => new Set((members.data?.departments ?? []).map((dep) => dep.id)),
    [members.data?.departments],
  );
  const userGroups = useMemo(
    () => buildMemberUserGroups(memberUsersList, activeUsersList, text),
    [memberUsersList, activeUsersList, text],
  );
  const departmentGroups = useMemo(() => {
    const active = flattenDepartments(tree.data ?? []).filter((dep) => dep.isActive);
    // Локальная фильтрация отделов с fallback по раскладке клавиатуры.
    const visible = filterWithLayoutFallback(active, text, (dep, q) =>
      dep.name.toLocaleLowerCase().includes(q),
    );
    return {
      selected: visible.filter((dep) => memberDepartments.has(dep.id)),
      others: visible.filter((dep) => !memberDepartments.has(dep.id)),
    };
  }, [memberDepartments, text, tree.data]);

  const usersLoading = members.isPending || (people.isPending && userGroups.selected.length === 0);
  const usersError = members.isError || people.isError;
  const departmentsLoading = members.isPending || tree.isPending;
  const departmentsError = members.isError || tree.isError;
  const hasUsers = userGroups.selected.length > 0 || userGroups.others.length > 0;
  const hasDepartments = departmentGroups.selected.length > 0 || departmentGroups.others.length > 0;

  const renderUserRow = (user: MemberUserOption) => (
    <Row
      key={user.id}
      on={user.selected}
      disabled={!canEdit || !members.data || pendingMembers.has(roleMemberKey('user', user.id))}
      label={withoutPatronymic(user.displayName)}
      hint={user.positionName ?? undefined}
      leading={
        <PersonAvatar
          name={user.displayName}
          avatarUrl={user.avatarUrl}
          className="size-6 shrink-0"
        />
      }
      onToggle={() =>
        toggle.mutate({
          roleId: role.id,
          target: {
            kind: 'user',
            ref: {
              id: user.id,
              displayName: user.displayName,
              avatarUrl: user.avatarUrl,
            },
          },
          add: !user.selected,
        })
      }
    />
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setText('');
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`${ui.access.membersAdd}: ${role.name}`}
          // Наведение/фокус = намерение открыть: состав уже грузится, флажки
          // появляются сразу отмеченными (без «пустого» кадра).
          onPointerEnter={() => prefetch(role.id)}
          onFocus={() => prefetch(role.id)}
          className="flex size-[1.8rem] shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/30"
        >
          <Plus className="size-[0.8rem]" strokeWidth={1.75} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="center" className="w-[22rem] min-w-0 max-w-[calc(100vw-1rem)] p-2">
        <p className="px-1.5 pb-1.5 text-sm font-medium">{ui.access.membersTitle(role.name)}</p>
        {departmentsAllowed ? (
          <SegmentedControl
            value={activeTab}
            options={[
              { value: 'users', label: ui.access.tabUsers },
              { value: 'departments', label: ui.access.tabDepartments },
            ]}
            onChange={(next) => {
              setTab(next);
              setText('');
            }}
            size="sm"
            className="mb-2 w-full [&>button]:flex-1"
            activeClassName={SEGMENTED_ACTIVE_TONAL}
          />
        ) : null}
        <div className="relative mb-1.5">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={ui.access.searchPlaceholder}
            aria-label={ui.access.searchPlaceholder}
            className="h-8 pl-8 text-sm"
          />
        </div>
        <div className="max-h-64 min-h-40 overflow-y-auto" data-no-scrollbar>
          {activeTab === 'users' ? (
            usersLoading ? (
              <LoadingSkeleton />
            ) : usersError ? (
              <LoadError
                onRetry={() => {
                  if (members.isError) void members.refetch();
                  if (people.isError) void people.refetch();
                }}
              />
            ) : !hasUsers ? (
              <Empty />
            ) : (
              <>
                {userGroups.selected.map(renderUserRow)}
                {userGroups.selected.length > 0 && userGroups.others.length > 0 ? (
                  <div className="my-1 border-t border-border/60" />
                ) : null}
                {userGroups.others.map(renderUserRow)}
              </>
            )
          ) : departmentsLoading ? (
            <LoadingSkeleton />
          ) : departmentsError ? (
            <LoadError
              onRetry={() => {
                if (members.isError) void members.refetch();
                if (tree.isError) void tree.refetch();
              }}
            />
          ) : !hasDepartments ? (
            <Empty />
          ) : (
            <>
              {departmentGroups.selected.map((dep) => (
                <Row
                  key={dep.id}
                  on
                  disabled={
                    !canEdit ||
                    !members.data ||
                    pendingMembers.has(roleMemberKey('department', dep.id))
                  }
                  label={dep.name}
                  indent={0}
                  onToggle={() =>
                    toggle.mutate({
                      roleId: role.id,
                      target: { kind: 'department', ref: { id: dep.id, name: dep.name } },
                      add: false,
                    })
                  }
                />
              ))}
              {departmentGroups.selected.length > 0 && departmentGroups.others.length > 0 ? (
                <div className="my-1 border-t border-border/60" />
              ) : null}
              {departmentGroups.others.map((dep) => (
                <Row
                  key={dep.id}
                  on={false}
                  disabled={
                    !canEdit ||
                    !members.data ||
                    pendingMembers.has(roleMemberKey('department', dep.id))
                  }
                  label={dep.name}
                  indent={dep.depth}
                  onToggle={() =>
                    toggle.mutate({
                      roleId: role.id,
                      target: { kind: 'department', ref: { id: dep.id, name: dep.name } },
                      add: true,
                    })
                  }
                />
              ))}
            </>
          )}
        </div>
        <p className="px-1.5 pt-2 text-xs text-muted-foreground">
          {departmentsAllowed ? ui.access.membersHint : ui.access.membersAdminHint}
        </p>
      </PopoverContent>
    </Popover>
  );
}

function LoadingSkeleton() {
  return (
    <div className="flex flex-col gap-1.5 p-1.5">
      {Array.from({ length: 4 }, (_, index) => (
        <Skeleton key={index} className="h-8 w-full" />
      ))}
    </div>
  );
}

function Empty() {
  return (
    <p className="px-2 py-6 text-center text-xs text-muted-foreground">{ui.access.notFound}</p>
  );
}

/** Состояние ошибки загрузки состава или справочников с кнопкой повтора. */
function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-col items-center gap-2 px-2 py-6 text-center">
      <p className="text-xs text-muted-foreground">{ui.common.loadError}</p>
      <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
        {ui.access.retry}
      </Button>
    </div>
  );
}

function Row({
  on,
  disabled,
  label,
  hint,
  leading,
  indent = 0,
  onToggle,
}: {
  on: boolean;
  disabled: boolean;
  label: string;
  hint?: string;
  leading?: ReactNode;
  indent?: number;
  onToggle: () => void;
}) {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-accent/60',
        disabled && 'cursor-default opacity-60',
      )}
      style={{ paddingLeft: `calc(0.375rem + ${indent} * 0.75rem)` }}
    >
      <Checkbox checked={on} disabled={disabled} onCheckedChange={onToggle} aria-label={label} />
      {leading}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{label}</span>
        {hint ? (
          <span className="block truncate text-label-sm text-muted-foreground">{hint}</span>
        ) : null}
      </span>
    </label>
  );
}
