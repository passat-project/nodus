import { Check, Clock, Network, Search, Shield, UserCheck, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  actorTokenKey,
  filtersStrings,
  Permission,
  ui,
  type ActorToken,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { AbsenceBadge } from '../absences/absence-badge.js';
import { flattenDepartments, useDepartmentTreeManagement } from '../api/departments-list.js';
import { useRoles } from '../api/roles.js';
import { useActiveUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { SubjectSelectedStrip } from '../ui/subject-picker/subject-picker-trigger.js';
import { loadRecentSubjects, pushRecentSubject } from '../ui/subject-picker/subject-recent.js';
import { SubjectStructureTree } from '../ui/subject-picker/subject-structure-tree.js';
import { actorTokenChipText } from './list-filters.js';

type SubjectTab = 'recent' | 'people' | 'structure' | 'roles';

/**
 * Полноширинный вложенный лист выбора сотрудников, отделов и ролей для мобильных фильтров (#1319):
 * рендерится с `overlay={false}` поверх `MobileFilterSheet` без двойного затемнения,
 * поддерживает все 4 вкладки (Недавние / Сотрудники / Структура / Роли) и цели ≥ 44px.
 */
export function MobileSubjectPickerSheet({
  open,
  title,
  tokens,
  labels,
  onChange,
  onClose,
}: {
  open: boolean;
  title: string;
  tokens: readonly ActorToken[];
  labels?: Readonly<Record<string, string>>;
  onChange: (nextTokens: ActorToken[], nextLabels: Record<string, string>) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SubjectTab>('recent');
  const [search, setSearch] = useState('');
  const [recent, setRecent] = useState(() => loadRecentSubjects());

  const permissions = useAuthStore((st) => st.user?.permissions);
  const canSeeOrg = (permissions ?? []).includes(Permission.DIRECTORY_READ);
  const s = filtersStrings.subjectPicker;

  const usersQuery = useActiveUsersList({ enabled: open });
  const deptTreeQuery = useDepartmentTreeManagement({ enabled: open && canSeeOrg });
  const rolesQuery = useRoles();

  const users = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data?.items]);
  const usersById = useMemo(() => new Map(users.map((u) => [u.id, u])), [users]);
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

  /** Переключает присутствие субъекта в выбранном наборе. */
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

  const handleClose = () => {
    setSearch('');
    onClose();
  };

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={(next) => {
        if (!next) handleClose();
      }}
      title={title}
      overlay={false}
      footer={
        <Button type="button" className="h-11 w-full" onClick={handleClose}>
          {ui.mobile.sheet.filtersDone}
        </Button>
      }
    >
      <div className="flex flex-col">
        {/* Поиск + горизонтальные вкладки (цели ≥ 44px) */}
        <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-border/60 bg-popover px-4 py-2.5">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={s.searchPlaceholder}
              aria-label={s.searchPlaceholder}
              className="h-10 rounded-xl pr-10 pl-9 text-base"
            />
            {search ? (
              <button
                type="button"
                data-compact-btn=""
                onClick={() => setSearch('')}
                aria-label={ui.filters.reset}
                className="absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded text-muted-foreground"
              >
                <X className="size-4" />
              </button>
            ) : null}
          </div>

          <div role="tablist" className="grid auto-cols-fr grid-flow-col gap-1">
            {navTabs
              .filter((t) => t.show)
              .map((t) => {
                const Icon = t.icon;
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(t.id)}
                    className={cn(
                      'flex min-h-10 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 py-1 text-xs font-medium transition-colors',
                      active
                        ? 'bg-primary/12 text-primary'
                        : 'text-muted-foreground active:bg-accent',
                    )}
                  >
                    <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{t.label}</span>
                  </button>
                );
              })}
          </div>
        </div>

        <SubjectSelectedStrip
          tokens={tokens}
          resolvedLabels={resolvedLabels}
          usersById={usersById}
          onRemove={toggleToken}
          onClearAll={() => onChange([], resolvedLabels)}
        />

        <div className="flex flex-col gap-0.5 p-2">
          {q ? (
            <>
              {filteredUsers.map((u) => (
                <MobilePersonRow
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
                        onClick={() => toggleToken(tok, r.name)}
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
              {filteredUsers.length === 0 &&
              filteredDepts.length === 0 &&
              filteredRoles.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                  {s.emptySearch}
                </p>
              ) : null}
            </>
          ) : tab === 'recent' ? (
            <>
              <button
                type="button"
                onClick={() => toggleToken({ kind: 'me' }, s.currentUserMe)}
                className={cn(
                  'flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2 text-left text-sm active:bg-accent',
                  selectedKeys.has('me') && 'bg-accent/55 font-medium',
                )}
              >
                <UserCheck className="size-4 shrink-0 text-primary" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 font-medium text-foreground">
                  {s.currentUserMe}
                </span>
                {selectedKeys.has('me') ? <Check className="size-4 text-primary" /> : null}
              </button>
              {recent.map((entry) => {
                const k = actorTokenKey(entry.token);
                const active = selectedKeys.has(k);
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => toggleToken(entry.token, entry.label)}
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
              {recent.length === 0
                ? users
                    .slice(0, 6)
                    .map((u) => (
                      <MobilePersonRow
                        key={u.id}
                        user={u}
                        selected={selectedKeys.has(`user:${u.id}`)}
                        onClick={() => toggleToken({ kind: 'user', id: u.id }, u.displayName)}
                      />
                    ))
                : null}
            </>
          ) : tab === 'people' ? (
            users.map((u) => (
              <MobilePersonRow
                key={u.id}
                user={u}
                selected={selectedKeys.has(`user:${u.id}`)}
                onClick={() => toggleToken({ kind: 'user', id: u.id }, u.displayName)}
              />
            ))
          ) : tab === 'structure' ? (
            <SubjectStructureTree
              nodes={deptNodes}
              usersByDept={usersByDept}
              selectedKeys={selectedKeys}
              onToggle={toggleToken}
            />
          ) : (
            roles.map((r) => {
              const tok: ActorToken = { kind: 'role', id: r.id };
              const active = selectedKeys.has(actorTokenKey(tok));
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => toggleToken(tok, r.name)}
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
          )}
        </div>
      </div>
    </AdaptiveSheet>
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
        <div className="flex items-center gap-1.5 text-foreground">
          <span className="truncate">{user.displayName}</span>
          <AbsenceBadge userId={user.id} />
        </div>
        {user.positionName ? (
          <div className="truncate text-xs text-muted-foreground">{user.positionName}</div>
        ) : null}
      </div>
      {selected ? <Check className="size-4 shrink-0 text-primary" /> : null}
    </button>
  );
}
