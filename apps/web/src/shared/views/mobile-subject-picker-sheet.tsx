import { Clock, Network, Search, Shield, Users, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  actorTokenKey,
  filterWithLayoutFallback,
  filtersStrings,
  Permission,
  ui,
  type ActorToken,
  type UserListItem,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { cn } from '@nodus/ui/lib/utils';

import { flattenDepartments, useDepartmentTreeManagement } from '../api/departments-list.js';
import { useRoles } from '../api/roles.js';
import { useUsersList } from '../api/users-list.js';
import { useAuthStore } from '../auth-store.js';
import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { SubjectSelectedStrip } from '../ui/subject-picker/subject-picker-trigger.js';
import { loadRecentSubjects, pushRecentSubject } from '../ui/subject-picker/subject-recent.js';
import {
  MobileSubjectPickerResults,
  type MobileSubjectTab,
} from './mobile-subject-picker-results.js';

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
  const [tab, setTab] = useState<MobileSubjectTab>('recent');
  const [search, setSearch] = useState('');
  const [recent, setRecent] = useState(() => loadRecentSubjects());

  const permissions = useAuthStore((st) => st.user?.permissions);
  const canSeeOrg = (permissions ?? []).includes(Permission.DIRECTORY_READ);
  const s = filtersStrings.subjectPicker;

  // Догружаем справочники при открытии листа или при наличии уже выбранных токенов соответствующего типа.
  const hasDeptToken = tokens.some((t) => t.kind === 'department' || t.kind === 'department_head');
  const hasRoleToken = tokens.some((t) => t.kind === 'role');
  const usersQuery = useUsersList({ enabled: open || tokens.some((t) => t.kind === 'user') });
  const deptTreeQuery = useDepartmentTreeManagement({
    enabled: (open || hasDeptToken) && canSeeOrg,
  });
  const rolesQuery = useRoles({ enabled: (open || hasRoleToken) && canSeeOrg });

  useEffect(() => {
    if (open) setRecent(loadRecentSubjects());
  }, [open]);

  const allUsers = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data?.items]);
  // Вкладки показывают только активных; уволенные находятся исключительно по поиску ФИО (#1873).
  const users = useMemo(() => allUsers.filter((u) => u.status === 'active'), [allUsers]);
  const deactivatedUsers = useMemo(
    () => allUsers.filter((u) => u.status === 'deactivated'),
    [allUsers],
  );
  const usersById = useMemo(() => new Map(allUsers.map((u) => [u.id, u])), [allUsers]);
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
    for (const u of allUsers) next[`user:${u.id}`] = u.displayName;
    for (const d of flatDepts) {
      next[`dept:${d.id}`] = d.name;
      next[`head:${d.id}`] = d.name;
    }
    for (const r of roles) next[`role:${r.id}`] = r.name;
    return next;
  }, [allUsers, flatDepts, labels, roles]);

  const selectedKeys = useMemo(() => new Set(tokens.map(actorTokenKey)), [tokens]);
  const activeRecent = useMemo(
    () =>
      recent.filter((entry) => {
        if (entry.token.kind !== 'user') return true;
        if (allUsers.length === 0) return true;
        return usersById.get(entry.token.id)?.status === 'active';
      }),
    [allUsers.length, recent, usersById],
  );

  /** Переключает присутствие субъекта в выбранном наборе (уволенные не пишутся в недавние). */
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
    const isDeactivatedUser = token.kind === 'user' && usersById.get(token.id)?.status !== 'active';
    if (!isDeactivatedUser) {
      setRecent(pushRecentSubject({ token, label }));
    }
    onChange([...tokens, token], nextLabels);
  };

  const q = search.trim();
  const filteredUsers = useMemo(
    () =>
      q
        ? filterWithLayoutFallback(
            users,
            q,
            (u, needle) =>
              u.displayName.toLowerCase().includes(needle) ||
              (u.positionName?.toLowerCase().includes(needle) ?? false) ||
              (u.departmentName?.toLowerCase().includes(needle) ?? false),
          )
        : users,
    [q, users],
  );
  const filteredDeactivatedUsers = useMemo(
    () =>
      q
        ? filterWithLayoutFallback(
            deactivatedUsers,
            q,
            (u, needle) =>
              u.displayName.toLowerCase().includes(needle) ||
              (u.positionName?.toLowerCase().includes(needle) ?? false) ||
              (u.departmentName?.toLowerCase().includes(needle) ?? false),
          )
        : [],
    [deactivatedUsers, q],
  );
  const filteredDepts = useMemo(
    () =>
      q
        ? filterWithLayoutFallback(
            flatDepts.filter((d) => d.isActive),
            q,
            (d, needle) => d.name.toLowerCase().includes(needle),
          )
        : [],
    [flatDepts, q],
  );
  const filteredRoles = useMemo(
    () =>
      q
        ? filterWithLayoutFallback(roles, q, (r, needle) => r.name.toLowerCase().includes(needle))
        : roles,
    [q, roles],
  );

  /** Навигационные вкладки мобильного листа выбора субъектов. */
  const navTabs: { id: MobileSubjectTab; label: string; icon: typeof Clock; show: boolean }[] = [
    { id: 'recent', label: s.tabs.recent, icon: Clock, show: true },
    { id: 'people', label: s.tabs.people, icon: Users, show: true },
    { id: 'structure', label: s.tabs.structure, icon: Network, show: canSeeOrg },
    { id: 'roles', label: s.tabs.roles, icon: Shield, show: canSeeOrg },
  ];

  /** Очищает поисковый запрос и закрывает вложенный лист. */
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
          <MobileSubjectPickerResults
            query={q}
            tab={tab}
            canSeeOrg={canSeeOrg}
            users={users}
            filteredUsers={filteredUsers}
            filteredDeactivatedUsers={filteredDeactivatedUsers}
            filteredDepts={filteredDepts}
            filteredRoles={filteredRoles}
            deptNodes={deptNodes}
            usersByDept={usersByDept}
            roles={roles}
            recent={activeRecent}
            selectedKeys={selectedKeys}
            resolvedLabels={resolvedLabels}
            onToggle={toggleToken}
          />
        </div>
      </div>
    </AdaptiveSheet>
  );
}
