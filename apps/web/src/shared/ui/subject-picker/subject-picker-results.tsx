import { Check, Network, Shield, UserCheck } from 'lucide-react';
import {
  actorTokenKey,
  filtersStrings,
  ui,
  type ActorToken,
  type DepartmentNode,
  type Role,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Spinner } from '@nodus/ui/components/spinner';
import { cn } from '@nodus/ui/lib/utils';

import type { DepartmentOption } from '../../api/departments-list.js';
import { actorTokenChipText } from '../../views/list-filters.js';
import { SubjectPersonRow as PersonRow } from './subject-picker-helpers.js';
import { SubjectStructureTree } from './subject-structure-tree.js';
import type { RecentSubjectEntry } from './subject-recent.js';

/** Идентификатор активной вкладки внутри попапа выборщика субъектов. */
export type SubjectTab = 'recent' | 'people' | 'structure' | 'roles';

/** Свойства области списка результатов выборщика субъектов. */
export interface SubjectPickerResultsProps {
  query: string;
  tab: SubjectTab;
  mode: 'filter_actors' | 'users_only';
  canSeeOrg: boolean;
  users: readonly UserListItem[];
  filteredUsers: readonly UserListItem[];
  /** Найденные по поисковому запросу уволенные сотрудники (показываются внизу результатов, #1873). */
  filteredDeactivatedUsers?: readonly UserListItem[];
  filteredDepts: readonly DepartmentOption[];
  filteredRoles: readonly Role[];
  deptNodes: readonly DepartmentNode[];
  usersByDept: ReadonlyMap<string, UserListItem[]>;
  roles: readonly Role[];
  recent: readonly RecentSubjectEntry[];
  selectedKeys: ReadonlySet<string>;
  resolvedLabels: Readonly<Record<string, string>>;
  /** Идёт загрузка активного справочника (W16-29). */
  isLoading?: boolean;
  /** Ошибка загрузки активного справочника (W16-29). */
  isError?: boolean;
  /** Повторить загрузку при ошибке. */
  onRetry?: () => void;
  onToggle: (token: ActorToken, label: string) => void;
}

/**
 * Список вариантов внутри попапа `SubjectPicker`: результаты поиска,
 * последние выборы, люди, оргструктура или роли.
 */
export function SubjectPickerResults({
  query,
  tab,
  mode,
  canSeeOrg,
  users,
  filteredUsers,
  filteredDeactivatedUsers = [],
  filteredDepts,
  filteredRoles,
  deptNodes,
  usersByDept,
  roles,
  recent,
  selectedKeys,
  resolvedLabels,
  isLoading = false,
  isError = false,
  onRetry,
  onToggle,
}: SubjectPickerResultsProps) {
  const s = filtersStrings.subjectPicker;

  if (isLoading) {
    return (
      <div className="flex h-36 items-center justify-center">
        <Spinner className="size-4 text-muted-foreground" />
      </div>
    );
  }
  if (isError) {
    return (
      <div className="flex h-36 flex-col items-center justify-center gap-2 px-3 text-center">
        <p className="text-xs text-muted-foreground">{ui.common.loadError}</p>
        {onRetry ? (
          <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
            {ui.common.retry}
          </Button>
        ) : null}
      </div>
    );
  }
  // В режиме `users_only` (напр. «История отсутствий») оставляем только конкретных людей;
  // без DIRECTORY_READ скрываем сохранённые в LRU org-токены отделов, руководителей и ролей (#1873).
  const visibleRecent =
    mode === 'users_only'
      ? recent.filter((entry) => entry.token.kind === 'user')
      : canSeeOrg
        ? recent
        : recent.filter(
            (entry) =>
              entry.token.kind !== 'department' &&
              entry.token.kind !== 'department_head' &&
              entry.token.kind !== 'role',
          );

  if (query) {
    return (
      <div className="flex flex-col gap-0.5">
        {filteredUsers.map((u) => (
          <PersonRow
            key={u.id}
            user={u}
            selected={selectedKeys.has(`user:${u.id}`)}
            onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
          />
        ))}
        {canSeeOrg
          ? filteredDepts.map((d) => {
              const tok: ActorToken = {
                kind: 'department',
                id: d.id,
                includeSubdepartments: true,
              };
              const active = selectedKeys.has(actorTokenKey(tok));
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => onToggle(tok, d.name)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
                    active && 'bg-accent font-medium',
                  )}
                >
                  <Network className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">{d.name}</span>
                  {active ? <Check className="size-3.5 text-primary" /> : null}
                </button>
              );
            })
          : null}
        {canSeeOrg
          ? filteredRoles.map((r) => {
              const tok: ActorToken = { kind: 'role', id: r.id };
              const active = selectedKeys.has(actorTokenKey(tok));
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onToggle(tok, r.name)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
                    active && 'bg-accent font-medium',
                  )}
                >
                  <Shield className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">{r.name}</span>
                  {active ? <Check className="size-3.5 text-primary" /> : null}
                </button>
              );
            })
          : null}
        {filteredDeactivatedUsers.length > 0 ? (
          <>
            <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
              {s.deactivatedHeading}
            </div>
            {filteredDeactivatedUsers.map((u) => (
              <PersonRow
                key={u.id}
                user={u}
                selected={selectedKeys.has(`user:${u.id}`)}
                onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
              />
            ))}
          </>
        ) : null}
        {filteredUsers.length === 0 &&
        filteredDeactivatedUsers.length === 0 &&
        filteredDepts.length === 0 &&
        filteredRoles.length === 0 ? (
          <div className="px-2 py-6 text-center text-xs text-muted-foreground">{s.emptySearch}</div>
        ) : null}
      </div>
    );
  }

  if (tab === 'recent') {
    return (
      <div className="flex flex-col gap-0.5">
        {mode === 'filter_actors' ? (
          <button
            type="button"
            onClick={() => onToggle({ kind: 'me' }, s.currentUserMe)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
              selectedKeys.has('me') && 'bg-accent font-medium',
            )}
          >
            <UserCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
            <span className="min-w-0 flex-1 font-medium text-foreground">{s.currentUserMe}</span>
            {selectedKeys.has('me') ? <Check className="size-3.5 text-primary" /> : null}
          </button>
        ) : null}
        {visibleRecent.length > 0 ? (
          <>
            <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
              {s.recentHeading}
            </div>
            {visibleRecent.map((entry) => {
              const k = actorTokenKey(entry.token);
              const active = selectedKeys.has(k);
              return (
                <button
                  key={k}
                  type="button"
                  onClick={() => onToggle(entry.token, entry.label)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
                    active && 'bg-accent font-medium',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    {actorTokenChipText(entry.token, {
                      ...resolvedLabels,
                      [k]: entry.label,
                    })}
                  </span>
                  {active ? <Check className="size-3.5 text-primary" /> : null}
                </button>
              );
            })}
          </>
        ) : users.length > 0 ? (
          <>
            <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
              {s.tabs.people}
            </div>
            {users.slice(0, 6).map((u) => (
              <PersonRow
                key={u.id}
                user={u}
                selected={selectedKeys.has(`user:${u.id}`)}
                onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
              />
            ))}
          </>
        ) : null}
      </div>
    );
  }

  if (tab === 'people') {
    return (
      <div className="flex flex-col gap-0.5">
        {users.map((u) => (
          <PersonRow
            key={u.id}
            user={u}
            selected={selectedKeys.has(`user:${u.id}`)}
            onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
          />
        ))}
      </div>
    );
  }

  if (tab === 'structure') {
    return (
      <SubjectStructureTree
        nodes={deptNodes}
        usersByDept={usersByDept}
        selectedKeys={selectedKeys}
        onToggle={onToggle}
      />
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {roles.map((r) => {
        const tok: ActorToken = { kind: 'role', id: r.id };
        const active = selectedKeys.has(actorTokenKey(tok));
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onToggle(tok, r.name)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent/60',
              active && 'bg-accent font-medium',
            )}
          >
            <Shield className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">{r.name}</span>
            {active ? <Check className="size-3.5 text-primary" /> : null}
          </button>
        );
      })}
    </div>
  );
}
