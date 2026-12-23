import { Building2, Check, Plus, Search, Shield } from 'lucide-react';
import { useMemo, useState } from 'react';
import { filterWithLayoutFallback, ui, type Role, type UserListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import type { DepartmentOption } from '../../../../shared/api/departments-list.js';
import { withoutPatronymic } from '../../../../shared/lib/format.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import {
  SEGMENTED_ACTIVE_TONAL,
  SegmentedControl,
} from '../../../../shared/ui/segmented-control.js';
import type { AccessSubjectKind } from './registry-access-model.js';

interface RegistryAccessAddPopoverProps {
  /** Доступные роли портала. */
  roles: readonly Role[];
  /** Плоский список управленческих подразделений с уровнем вложенности `depth`. */
  departments: readonly DepartmentOption[];
  /** Активные сотрудники портала. */
  users: readonly UserListItem[];
  /** Уже добавленные ключи вида `${kind}:${id}` (для отметки галочкой). */
  existingKeys: ReadonlySet<string>;
  /** Коллбек выбора роли, подразделения или сотрудника. */
  onAdd: (kind: AccessSubjectKind, id: string) => void;
}

/**
 * Единый компактный пикер добавления субъекта в права доступа реестра (#636):
 * три вкладки («Роли» / «Подразделения» / «Сотрудники») + мгновенный поиск,
 * выполнен по канону `RoleMembersPopover` без громоздких чеклистов на экране.
 */
export function RegistryAccessAddPopover({
  roles,
  departments,
  users,
  existingKeys,
  onAdd,
}: RegistryAccessAddPopoverProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<AccessSubjectKind>('role');
  const [query, setQuery] = useState('');
  const t = ui.registries.access;
  const normalized = query.trim();

  // Фильтрация ролей, активных подразделений и сотрудников с fallback по раскладке.
  const filteredRoles = useMemo(
    () => filterWithLayoutFallback(roles, query, (role, q) => role.name.toLowerCase().includes(q)),
    [roles, query],
  );

  const activeDepartments = useMemo(() => departments.filter((dep) => dep.isActive), [departments]);
  const filteredDepartments = useMemo(
    () =>
      filterWithLayoutFallback(activeDepartments, query, (dep, q) =>
        dep.name.toLowerCase().includes(q),
      ),
    [activeDepartments, query],
  );

  const filteredUsers = useMemo(
    () =>
      filterWithLayoutFallback(
        users,
        query,
        (user, q) =>
          user.displayName.toLowerCase().includes(q) ||
          (user.positionName ?? '').toLowerCase().includes(q) ||
          user.email.toLowerCase().includes(q),
      ),
    [users, query],
  );

  /** Выбирает субъект (если его ещё нет в списке) и закрывает поповер. */
  const handleSelect = (kind: AccessSubjectKind, id: string) => {
    if (!existingKeys.has(`${kind}:${id}`)) {
      onAdd(kind, id);
    }
    setOpen(false);
    setQuery('');
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs">
          <Plus className="size-3.5" strokeWidth={1.75} />
          <span className="leading-none pt-px">{t.addGrant}</span>
        </Button>
      </PopoverTrigger>

      <PopoverContent align="end" className="w-80 p-2">
        <SegmentedControl
          value={tab}
          options={[
            { value: 'role', label: t.roles },
            { value: 'department', label: t.departments },
            { value: 'user', label: t.users },
          ]}
          onChange={(next) => {
            setTab(next);
            setQuery('');
          }}
          size="sm"
          className="mb-2 w-full [&>button]:flex-1"
          activeClassName={SEGMENTED_ACTIVE_TONAL}
        />

        <div className="relative mb-1.5">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t.searchPlaceholder}
            aria-label={t.searchPlaceholder}
            className="h-8 pl-8 text-xs"
            autoFocus
          />
        </div>

        <div className="max-h-60 min-h-36 overflow-y-auto" data-no-scrollbar>
          {tab === 'role' ? (
            filteredRoles.length === 0 ? (
              <EmptyList />
            ) : (
              filteredRoles.map((role) => {
                const exists = existingKeys.has(`role:${role.id}`);
                return (
                  <button
                    key={role.id}
                    type="button"
                    onClick={() => handleSelect('role', role.id)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60',
                      exists && 'text-muted-foreground',
                    )}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                      <Shield className="size-3.5" strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {role.name}
                    </span>
                    {exists ? (
                      <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2} />
                    ) : null}
                  </button>
                );
              })
            )
          ) : tab === 'department' ? (
            filteredDepartments.length === 0 ? (
              <EmptyList />
            ) : (
              filteredDepartments.map((dep) => {
                const exists = existingKeys.has(`department:${dep.id}`);
                const indent = normalized ? 0 : dep.depth;
                return (
                  <button
                    key={dep.id}
                    type="button"
                    onClick={() => handleSelect('department', dep.id)}
                    style={{ paddingLeft: `calc(0.5rem + ${indent} * 0.75rem)` }}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left text-xs transition-colors hover:bg-accent/60',
                      exists && 'text-muted-foreground',
                    )}
                  >
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                      <Building2 className="size-3.5" strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {dep.name}
                    </span>
                    {exists ? (
                      <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2} />
                    ) : null}
                  </button>
                );
              })
            )
          ) : filteredUsers.length === 0 ? (
            <EmptyList />
          ) : (
            filteredUsers.map((user) => {
              const exists = existingKeys.has(`user:${user.id}`);
              return (
                <button
                  key={user.id}
                  type="button"
                  onClick={() => handleSelect('user', user.id)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60',
                    exists && 'text-muted-foreground',
                  )}
                >
                  <PersonAvatar
                    name={user.displayName}
                    avatarUrl={user.avatarUrl}
                    className="size-6 shrink-0"
                    decorative
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">
                      {withoutPatronymic(user.displayName)}
                    </span>
                    {user.positionName ? (
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {user.positionName}
                      </span>
                    ) : null}
                  </span>
                  {exists ? (
                    <Check className="size-3.5 shrink-0 text-primary" strokeWidth={2} />
                  ) : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Пустое состояние списка внутри пикера при отсутствии совпадений. */
function EmptyList() {
  return (
    <p className="px-2 py-8 text-center text-xs text-muted-foreground">
      {ui.registries.access.notFound}
    </p>
  );
}
