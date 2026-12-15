import { Check, Clock, Network, Shield, UserCheck, Users, X } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  actorTokenKey,
  filtersStrings,
  Permission,
  type ActorToken,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../../absences/absence-badge.js';
import { useDepartmentTreeManagement, flattenDepartments } from '../../api/departments-list.js';
import { useRoles } from '../../api/roles.js';
import { useActiveUsersList } from '../../api/users-list.js';
import { useAuthStore } from '../../auth-store.js';
import { actorTokenChipText } from '../../views/list-filters.js';
import { PersonAvatar } from '../person-avatar.js';
import { loadRecentSubjects, pushRecentSubject } from './subject-recent.js';
import { SubjectStructureTree } from './subject-structure-tree.js';

type SubjectTab = 'recent' | 'people' | 'structure' | 'roles';

/**
 * Универсальный выборщик людей, отделов и ролей с 4 вертикальными иконками-вкладками слева
 * (модель Битрикс24, #1319 и общий UI-фундамент для #1444).
 *
 * WAI-ARIA APG:
 * - `role="combobox"` на инпуте поиска;
 * - `Backspace` в пустом поиске удаляет последний чип;
 * - `Escape` закрывает только внутренний поповер (`stopPropagation`), не закрывая родительский диалог;
 * - уникальные `aria-label` на каждом крестике чипа;
 * - без `Permission.DIRECTORY_READ` вкладки «Структура» и «Роли» скрыты.
 */
export function SubjectPicker({
  tokens,
  labels,
  onChange,
  mode = 'filter_actors',
  trigger,
  ariaLabel,
}: {
  tokens: readonly ActorToken[];
  labels?: Readonly<Record<string, string>>;
  onChange: (nextTokens: ActorToken[], nextLabels: Record<string, string>) => void;
  mode?: 'filter_actors' | 'users_only';
  trigger?: ReactNode;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<SubjectTab>('recent');
  const [search, setSearch] = useState('');
  const [recent, setRecent] = useState(() => loadRecentSubjects());
  const inputRef = useRef<HTMLInputElement>(null);

  const permissions = useAuthStore((st) => st.user?.permissions);
  const canSeeOrg =
    mode === 'filter_actors' && (permissions ?? []).includes(Permission.DIRECTORY_READ);
  const s = filtersStrings.subjectPicker;

  const usersQuery = useActiveUsersList({ enabled: open });
  const deptTreeQuery = useDepartmentTreeManagement({ enabled: open && canSeeOrg });
  const rolesQuery = useRoles();

  const users = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data?.items]);
  const deptNodes = useMemo(() => deptTreeQuery.data ?? [], [deptTreeQuery.data]);
  const flatDepts = useMemo(() => flattenDepartments(deptNodes), [deptNodes]);
  const roles = useMemo(() => rolesQuery.data ?? [], [rolesQuery.data]);

  const usersByDept = useMemo(() => {
    const map = new Map<string, UserListItem[]>();
    for (const u of users) {
      if (!u.departmentId) continue;
      const list = map.get(u.departmentId) ?? [];
      list.push(u);
      map.set(u.departmentId, list);
    }
    return map;
  }, [users]);

  const resolvedLabels = useMemo(() => {
    const next: Record<string, string> = { ...(labels ?? {}) };
    for (const u of users) next[`user:${u.id}`] = u.displayName;
    for (const d of flatDepts) {
      next[`dept:${d.id}`] = d.name;
      next[`head:${d.id}`] = d.name;
    }
    for (const r of roles) next[`role:${r.id}`] = r.name;
    return next;
  }, [flatDepts, labels, roles, users]);

  const selectedKeys = useMemo(() => new Set(tokens.map(actorTokenKey)), [tokens]);

  const toggleToken = (token: ActorToken, label: string) => {
    const key = actorTokenKey(token);
    const nextLabels = { ...resolvedLabels };
    if (token.kind === 'user') nextLabels[`user:${token.id}`] = label;
    if (token.kind === 'department') nextLabels[`dept:${token.id}`] = label;
    if (token.kind === 'department_head') nextLabels[`head:${token.id}`] = label;
    if (token.kind === 'role') nextLabels[`role:${token.id}`] = label;

    if (selectedKeys.has(key)) {
      onChange(
        tokens.filter((t) => actorTokenKey(t) !== key),
        nextLabels,
      );
      return;
    }
    setRecent(pushRecentSubject({ token, label }));
    onChange([...tokens, token], nextLabels);
  };

  const q = search.trim().toLowerCase();
  const filteredUsers = useMemo(
    () =>
      q
        ? users.filter(
            (u) =>
              u.displayName.toLowerCase().includes(q) ||
              (u.positionName?.toLowerCase().includes(q) ?? false) ||
              (u.departmentName?.toLowerCase().includes(q) ?? false),
          )
        : users,
    [q, users],
  );
  const filteredDepts = useMemo(
    () => (q ? flatDepts.filter((d) => d.isActive && d.name.toLowerCase().includes(q)) : []),
    [flatDepts, q],
  );
  const filteredRoles = useMemo(
    () => (q ? roles.filter((r) => r.name.toLowerCase().includes(q)) : roles),
    [q, roles],
  );

  const navTabs: { id: SubjectTab; label: string; icon: typeof Clock; show: boolean }[] = [
    { id: 'recent', label: s.tabs.recent, icon: Clock, show: true },
    { id: 'people', label: s.tabs.people, icon: Users, show: true },
    { id: 'structure', label: s.tabs.structure, icon: Network, show: canSeeOrg },
    { id: 'roles', label: s.tabs.roles, icon: Shield, show: canSeeOrg },
  ];

  const defaultTrigger = (
    <button
      type="button"
      aria-label={ariaLabel ?? s.placeholder}
      className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-md border border-input bg-background px-2 py-1 text-left text-xs transition-colors hover:border-border focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      {tokens.length === 0 ? (
        <span className="whitespace-nowrap text-muted-foreground">{s.placeholder}</span>
      ) : (
        tokens.map((tok) => {
          const text = actorTokenChipText(tok, resolvedLabels);
          return (
            <span
              key={actorTokenKey(tok)}
              className="inline-flex items-center gap-1 rounded bg-accent px-1.5 py-0.5 text-xs text-foreground"
            >
              <span>{text}</span>
              <span
                role="button"
                tabIndex={0}
                aria-label={`${s.removeTokenAria} ${text}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleToken(tok, text);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    toggleToken(tok, text);
                  }
                }}
                className="cursor-pointer rounded text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" strokeWidth={1.75} />
              </span>
            </span>
          );
        })
      )}
    </button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setSearch('');
      }}
    >
      <PopoverTrigger asChild>{trigger ?? defaultTrigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-[26rem] p-0"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
        }}
        onEscapeKeyDown={(e) => {
          e.stopPropagation();
          setOpen(false);
        }}
      >
        <div className="flex h-[22rem] min-h-0">
          {/* Левая вертикальная рейка из 4 вкладок-иконок */}
          <div
            role="tablist"
            aria-orientation="vertical"
            className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border bg-muted/40 py-2"
          >
            {navTabs
              .filter((t) => t.show)
              .map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <Tooltip key={t.id}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        aria-label={t.label}
                        onClick={() => setTab(t.id)}
                        className={cn(
                          'flex size-8 items-center justify-center rounded-md transition-colors',
                          active
                            ? 'bg-accent text-foreground'
                            : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                        )}
                      >
                        <Icon className="size-4" strokeWidth={1.75} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="left">{t.label}</TooltipContent>
                  </Tooltip>
                );
              })}
          </div>

          {/* Правая рабочая область */}
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="border-b border-border/60 p-2">
              <Input
                ref={inputRef}
                role="combobox"
                aria-expanded={open}
                aria-label={s.searchPlaceholder}
                placeholder={s.searchPlaceholder}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setOpen(false);
                    return;
                  }
                  if (e.key === 'Backspace' && search === '' && tokens.length > 0) {
                    const last = tokens[tokens.length - 1]!;
                    toggleToken(last, actorTokenChipText(last, resolvedLabels));
                  }
                }}
                className="h-8 text-xs"
              />
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {q ? (
                <div className="flex flex-col gap-0.5">
                  {filteredUsers.map((u) => (
                    <PersonRow
                      key={u.id}
                      user={u}
                      selected={selectedKeys.has(`user:${u.id}`)}
                      onClick={() => toggleToken({ kind: 'user', id: u.id }, u.displayName)}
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
                            onClick={() => toggleToken(tok, d.name)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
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
                            onClick={() => toggleToken(tok, r.name)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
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
                  {filteredUsers.length === 0 &&
                  filteredDepts.length === 0 &&
                  filteredRoles.length === 0 ? (
                    <div className="px-2 py-6 text-center text-xs text-muted-foreground">
                      {s.emptySearch}
                    </div>
                  ) : null}
                </div>
              ) : tab === 'recent' ? (
                <div className="flex flex-col gap-0.5">
                  {mode === 'filter_actors' ? (
                    <button
                      type="button"
                      onClick={() => toggleToken({ kind: 'me' }, s.currentUserMe)}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
                        selectedKeys.has('me') && 'bg-accent font-medium',
                      )}
                    >
                      <UserCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
                      <span className="min-w-0 flex-1 font-medium text-foreground">
                        {s.currentUserMe}
                      </span>
                      {selectedKeys.has('me') ? <Check className="size-3.5 text-primary" /> : null}
                    </button>
                  ) : null}
                  {recent.length > 0 ? (
                    <>
                      <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-muted-foreground">
                        {s.recentHeading}
                      </div>
                      {recent.map((entry) => {
                        const k = actorTokenKey(entry.token);
                        const active = selectedKeys.has(k);
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => toggleToken(entry.token, entry.label)}
                            className={cn(
                              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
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
                          onClick={() => toggleToken({ kind: 'user', id: u.id }, u.displayName)}
                        />
                      ))}
                    </>
                  ) : null}
                </div>
              ) : tab === 'people' ? (
                <div className="flex flex-col gap-0.5">
                  {users.map((u) => (
                    <PersonRow
                      key={u.id}
                      user={u}
                      selected={selectedKeys.has(`user:${u.id}`)}
                      onClick={() => toggleToken({ kind: 'user', id: u.id }, u.displayName)}
                    />
                  ))}
                </div>
              ) : tab === 'structure' ? (
                <SubjectStructureTree
                  nodes={deptNodes}
                  usersByDept={usersByDept}
                  selectedKeys={selectedKeys}
                  onToggle={toggleToken}
                />
              ) : (
                <div className="flex flex-col gap-0.5">
                  {roles.map((r) => {
                    const tok: ActorToken = { kind: 'role', id: r.id };
                    const active = selectedKeys.has(actorTokenKey(tok));
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => toggleToken(tok, r.name)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/60',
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
              )}
            </div>

            <div className="flex items-center justify-between border-t border-border/60 px-2.5 py-1.5">
              <span className="text-xs text-muted-foreground tabular-nums">
                {tokens.length > 0 ? `${s.selectedCount} ${tokens.length}` : ''}
              </span>
              <div className="flex items-center gap-1">
                {tokens.length > 0 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => onChange([], resolvedLabels)}
                  >
                    {s.clear}
                  </Button>
                ) : null}
                <Button type="button" className="h-7 px-2.5 text-xs" onClick={() => setOpen(false)}>
                  {s.done}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function PersonRow({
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
        'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60',
        selected && 'bg-accent font-medium',
      )}
    >
      <PersonAvatar
        name={user.displayName}
        avatarUrl={user.avatarUrl}
        className="size-6 shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-foreground">
          <span>{user.displayName}</span>
          <AbsenceBadge userId={user.id} />
        </div>
        {user.positionName ? (
          <div className="text-[11px] text-muted-foreground">{user.positionName}</div>
        ) : null}
      </div>
      {selected ? <Check className="size-3.5 shrink-0 text-primary" /> : null}
    </button>
  );
}
