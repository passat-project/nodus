import { Check, Network, Shield, UserCheck } from 'lucide-react';
import {
  actorTokenKey,
  filtersStrings,
  type ActorToken,
  type DepartmentNode,
  type Role,
  type UserListItem,
} from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../absences/absence-badge.js';
import type { DepartmentOption } from '../api/departments-list.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { UserDeactivatedBadge } from '../ui/user-deactivated-badge.js';
import type { RecentSubjectEntry } from '../ui/subject-picker/subject-recent.js';
import { SubjectStructureTree } from '../ui/subject-picker/subject-structure-tree.js';
import { actorTokenChipText } from './list-filters.js';

/** Идентификатор активной вкладки мобильного выборщика субъектов. */
export type MobileSubjectTab = 'recent' | 'people' | 'structure' | 'roles';

/** Свойства области списка результатов мобильного выборщика субъектов. */
export interface MobileSubjectPickerResultsProps {
  query: string;
  tab: MobileSubjectTab;
  canSeeOrg: boolean;
  users: readonly UserListItem[];
  filteredUsers: readonly UserListItem[];
  /** Найденные по поисковому запросу уволенные сотрудники (внизу результатов, #1873). */
  filteredDeactivatedUsers?: readonly UserListItem[];
  filteredDepts: readonly DepartmentOption[];
  filteredRoles: readonly Role[];
  deptNodes: readonly DepartmentNode[];
  usersByDept: ReadonlyMap<string, UserListItem[]>;
  roles: readonly Role[];
  recent: readonly RecentSubjectEntry[];
  selectedKeys: ReadonlySet<string>;
  resolvedLabels: Readonly<Record<string, string>>;
  onToggle: (token: ActorToken, label: string) => void;
}

/**
 * Список вариантов мобильного выборщика субъектов (#1319):
 * поиск по людям/отделам/ролям, недавние выборы, полный список, оргструктура или роли.
 */
export function MobileSubjectPickerResults({
  query,
  tab,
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
  onToggle,
}: MobileSubjectPickerResultsProps) {
  const s = filtersStrings.subjectPicker;
  // Без DIRECTORY_READ скрываем сохранённые в LRU org-токены отделов, руководителей и ролей.
  const visibleRecent = canSeeOrg
    ? recent
    : recent.filter(
        (entry) =>
          entry.token.kind !== 'department' &&
          entry.token.kind !== 'department_head' &&
          entry.token.kind !== 'role',
      );

  if (query) {
    return (
      <>
        {filteredUsers.map((u) => (
          <MobilePersonRow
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
                    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
                    active && 'bg-accent/55 font-medium',
                  )}
                >
                  <Network className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">{d.name}</span>
                  {active ? <Check className="size-4 text-primary" /> : null}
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
                    'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
                    active && 'bg-accent/55 font-medium',
                  )}
                >
                  <Shield className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">{r.name}</span>
                  {active ? <Check className="size-4 text-primary" /> : null}
                </button>
              );
            })
          : null}
        {filteredDeactivatedUsers.length > 0 ? (
          <>
            <div className="px-3.5 pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {s.deactivatedHeading}
            </div>
            {filteredDeactivatedUsers.map((u) => (
              <MobilePersonRow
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
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">{s.emptySearch}</p>
        ) : null}
      </>
    );
  }

  if (tab === 'recent') {
    return (
      <>
        <button
          type="button"
          onClick={() => onToggle({ kind: 'me' }, s.currentUserMe)}
          className={cn(
            'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
            selectedKeys.has('me') && 'bg-accent/55 font-medium',
          )}
        >
          <UserCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
          <span className="min-w-0 flex-1 font-medium text-foreground">{s.currentUserMe}</span>
          {selectedKeys.has('me') ? <Check className="size-4 text-primary" /> : null}
        </button>
        {visibleRecent.map((entry) => {
          const k = actorTokenKey(entry.token);
          const active = selectedKeys.has(k);
          return (
            <button
              key={k}
              type="button"
              onClick={() => onToggle(entry.token, entry.label)}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
                active && 'bg-accent/55 font-medium',
              )}
            >
              <span className="min-w-0 flex-1">
                {actorTokenChipText(entry.token, { ...resolvedLabels, [k]: entry.label })}
              </span>
              {active ? <Check className="size-4 text-primary" /> : null}
            </button>
          );
        })}
        {visibleRecent.length === 0
          ? users
              .slice(0, 6)
              .map((u) => (
                <MobilePersonRow
                  key={u.id}
                  user={u}
                  selected={selectedKeys.has(`user:${u.id}`)}
                  onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
                />
              ))
          : null}
      </>
    );
  }

  if (tab === 'people') {
    return (
      <>
        {users.map((u) => (
          <MobilePersonRow
            key={u.id}
            user={u}
            selected={selectedKeys.has(`user:${u.id}`)}
            onClick={() => onToggle({ kind: 'user', id: u.id }, u.displayName)}
          />
        ))}
      </>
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
    <>
      {roles.map((r) => {
        const tok: ActorToken = { kind: 'role', id: r.id };
        const active = selectedKeys.has(actorTokenKey(tok));
        return (
          <button
            key={r.id}
            type="button"
            onClick={() => onToggle(tok, r.name)}
            className={cn(
              'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
              active && 'bg-accent/55 font-medium',
            )}
          >
            <Shield className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">{r.name}</span>
            {active ? <Check className="size-4 text-primary" /> : null}
          </button>
        );
      })}
    </>
  );
}

/** Строка сотрудника в мобильном выборщике субъектов (`min-h-12`). */
function MobilePersonRow({
  user,
  selected,
  onClick,
}: {
  user: UserListItem;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm transition-colors active:bg-accent',
        selected && 'bg-accent/55 font-medium',
      )}
    >
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        decorative
        className="size-7 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div
          className={cn(
            'flex items-center gap-1.5',
            user.status === 'deactivated' ? 'text-muted-foreground' : 'text-foreground',
          )}
        >
          <span className="truncate">{user.displayName}</span>
          {user.status === 'deactivated' ? (
            <UserDeactivatedBadge status={user.status} />
          ) : (
            <AbsenceBadge userId={user.id} />
          )}
        </div>
        {user.positionName ? (
          <div className="truncate text-xs text-muted-foreground">{user.positionName}</div>
        ) : null}
      </div>
      {selected ? <Check className="size-4 shrink-0 text-primary" /> : null}
    </button>
  );
}
