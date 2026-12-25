import { Clock, Network, Shield, Users } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import {
  actorTokenKey,
  filtersStrings,
  Permission,
  type ActorToken,
  type UserListItem,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { flattenDepartments, useDepartmentTreeManagement } from '../../api/departments-list.js';
import { useRoles } from '../../api/roles.js';
import { useUsersList } from '../../api/users-list.js';
import { useAuthStore } from '../../auth-store.js';
import { actorTokenChipText } from '../../views/list-filters.js';
import {
  filterActiveRecentSubjects,
  filterSubjectDepts,
  filterSubjectRoles,
  filterSubjectUsers,
} from './subject-picker-helpers.js';
import { SubjectPickerResults, type SubjectTab } from './subject-picker-results.js';
import { SubjectPickerTrigger, SubjectSelectedStrip } from './subject-picker-trigger.js';
import { loadRecentSubjects, pushRecentSubject } from './subject-recent.js';

/**
 * Универсальный выборщик людей, отделов и ролей с 4 вертикальными иконками-вкладками слева
 * (модель Битрикс24, #1319 / #1444):
 * - фиксированная высота триггера `h-8` со стеком аватарок (попап не прыгает);
 * - выбранные отображаются сверху при открытии; выбор применяется мгновенно (без бара «Готово»);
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
  // Если право `DIRECTORY_READ` отозвано или режим сменился на `users_only`, не остаёмся на скрытой вкладке (W16-29).
  const activeTab: SubjectTab =
    !canSeeOrg && (tab === 'structure' || tab === 'roles') ? 'people' : tab;
  const s = filtersStrings.subjectPicker;

  // Загружаем справочники при открытии или когда уже выбраны токены, чтобы триггер сразу показывал имена и аватары.
  const hasUserToken = tokens.some((t) => t.kind === 'user');
  const hasDeptToken = tokens.some((t) => t.kind === 'department' || t.kind === 'department_head');
  const hasRoleToken = tokens.some((t) => t.kind === 'role');
  const usersQuery = useUsersList({ enabled: open || hasUserToken });
  const deptTreeQuery = useDepartmentTreeManagement({
    enabled: (open || hasDeptToken) && canSeeOrg,
  });
  const rolesQuery = useRoles({ enabled: (open || hasRoleToken) && canSeeOrg });

  const allUsers = useMemo(() => usersQuery.data?.items ?? [], [usersQuery.data?.items]);
  // Вкладки «Сотрудники», «Структура» и «Недавние» показывают только действующих;
  // уволенные находятся исключительно при явном поиске по фамилии/имени (#1873).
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
    () => filterActiveRecentSubjects(recent, usersById, allUsers.length > 0),
    [allUsers.length, recent, usersById],
  );

  /** Переключает выбор токена субъекта и синхронизирует локальный список недавних (без уволенных). */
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
  const filteredUsers = useMemo(() => filterSubjectUsers(users, q), [q, users]);
  const filteredDeactivatedUsers = useMemo(
    () => (q ? filterSubjectUsers(deactivatedUsers, q) : []),
    [deactivatedUsers, q],
  );
  const filteredDepts = useMemo(() => filterSubjectDepts(flatDepts, q), [flatDepts, q]);
  const filteredRoles = useMemo(() => filterSubjectRoles(roles, q), [q, roles]);

  /** Навигационные вкладки левой вертикальной панели пикера. */
  const navTabs: { id: SubjectTab; label: string; icon: typeof Clock; show: boolean }[] = [
    { id: 'recent', label: s.tabs.recent, icon: Clock, show: true },
    { id: 'people', label: s.tabs.people, icon: Users, show: true },
    { id: 'structure', label: s.tabs.structure, icon: Network, show: canSeeOrg },
    { id: 'roles', label: s.tabs.roles, icon: Shield, show: canSeeOrg },
  ];

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setRecent(loadRecentSubjects());
        else setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        {trigger ?? (
          <SubjectPickerTrigger
            tokens={tokens}
            resolvedLabels={resolvedLabels}
            usersById={usersById}
            ariaLabel={ariaLabel}
            onClear={() => onChange([], resolvedLabels)}
          />
        )}
      </PopoverTrigger>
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
          <div
            role="tablist"
            aria-orientation="vertical"
            className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border bg-muted/40 py-2"
          >
            {navTabs
              .filter((t) => t.show)
              .map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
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
                className="h-8 text-sm"
              />
            </div>

            <SubjectSelectedStrip
              tokens={tokens}
              resolvedLabels={resolvedLabels}
              usersById={usersById}
              onRemove={toggleToken}
              onClearAll={() => onChange([], resolvedLabels)}
            />

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              <SubjectPickerResults
                query={q}
                tab={activeTab}
                mode={mode}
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
                isLoading={
                  (activeTab === 'people' && usersQuery.isPending && users.length === 0) ||
                  (activeTab === 'structure' &&
                    deptTreeQuery.isPending &&
                    deptNodes.length === 0) ||
                  (activeTab === 'roles' && rolesQuery.isPending && roles.length === 0) ||
                  (Boolean(q) && usersQuery.isPending && users.length === 0)
                }
                isError={
                  (activeTab === 'people' && usersQuery.isError && users.length === 0) ||
                  (activeTab === 'structure' && deptTreeQuery.isError && deptNodes.length === 0) ||
                  (activeTab === 'roles' && rolesQuery.isError && roles.length === 0) ||
                  (Boolean(q) && usersQuery.isError && users.length === 0)
                }
                onRetry={() => {
                  // Повторяем все упавшие справочники, включая поиск по сотрудникам с чужих вкладок (W16-29).
                  if (usersQuery.isError) void usersQuery.refetch();
                  if (canSeeOrg && deptTreeQuery.isError) void deptTreeQuery.refetch();
                  if (canSeeOrg && rolesQuery.isError) void rolesQuery.refetch();
                }}
                onToggle={toggleToken}
              />
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
