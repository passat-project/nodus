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
import type { ResourceSubjectKind } from './resource-type-access-model.js';

/**
 * Компактный пикер добавления роли, подразделения или сотрудника в особые права
 * типа ресурса (1:1 с `RegistryAccessAddPopover`).
 */
export function ResourceAccessAddPopover({
  roles,
  departments,
  users,
  existingKeys,
  onAdd,
}: {
  roles: readonly Role[];
  departments: readonly DepartmentOption[];
  users: readonly UserListItem[];
  existingKeys: ReadonlySet<string>;
  onAdd: (kind: ResourceSubjectKind, id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ResourceSubjectKind>('role');
  const [query, setQuery] = useState('');
  const t = ui.calendar.admin.access;
  const normalized = query.trim().toLowerCase();

  // Поиск ролей, подразделений и пользователей с fallback по раскладке клавиатуры.
  const filteredRoles = useMemo(
    () =>
      filterWithLayoutFallback(roles, query, (role, needle) =>
        role.name.toLowerCase().includes(needle),
      ),
    [roles, query],
  );
  const filteredDepartments = useMemo(
    () =>
      filterWithLayoutFallback(
        departments.filter((dep) => dep.isActive),
        query,
        (dep, needle) => dep.name.toLowerCase().includes(needle),
      ),
    [departments, query],
  );
  const filteredUsers = useMemo(
    () =>
      filterWithLayoutFallback(
        users,
        query,
        (user, needle) =>
          user.displayName.toLowerCase().includes(needle) ||
          (user.positionName ?? '').toLowerCase().includes(needle) ||
          user.email.toLowerCase().includes(needle),
      ),
    [users, query],
  );

  const handleSelect = (kind: ResourceSubjectKind, id: string) => {
    if (!existingKeys.has(`${kind}:${id}`)) onAdd(kind, id);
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
        <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-xs">
          <Plus className="size-4" strokeWidth={1.75} />
          <span>{t.addGrant}</span>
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
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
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
              <p className="px-2 py-8 text-center text-xs text-muted-foreground">{t.notFound}</p>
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
                      <Shield className="size-4" strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {role.name}
                    </span>
                    {exists ? <Check className="size-4 shrink-0 text-primary" /> : null}
                  </button>
                );
              })
            )
          ) : tab === 'department' ? (
            filteredDepartments.length === 0 ? (
              <p className="px-2 py-8 text-center text-xs text-muted-foreground">{t.notFound}</p>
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
                      <Building2 className="size-4" strokeWidth={1.75} />
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {dep.name}
                    </span>
                    {exists ? <Check className="size-4 shrink-0 text-primary" /> : null}
                  </button>
                );
              })
            )
          ) : filteredUsers.length === 0 ? (
            <p className="px-2 py-8 text-center text-xs text-muted-foreground">{t.notFound}</p>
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
                  {exists ? <Check className="size-4 shrink-0 text-primary" /> : null}
                </button>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
