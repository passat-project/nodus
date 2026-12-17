import { useQueries } from '@tanstack/react-query';
import { useMemo } from 'react';
import {
  Permission,
  ui,
  type Absence,
  type AbsenceType,
  type AbsenceViewerScope,
  type RoleMembers,
  type UserListItem,
} from '@nodus/contracts';

import { useDepartmentsList } from '../../../shared/api/departments-list.js';
import { fetchRoleMembers, roleMembersKey } from '../../../shared/api/role-admin.js';
import { useUsersList } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { applyListFilters, type FilterState } from '../../../shared/views/list-filters.js';
import { useFilterWorkspace } from '../../../shared/views/use-filter-workspace.js';
import { useAbsenceScope, useAbsencesWindow } from '../api/absences-api.js';
import { collectActiveRoleIds } from './absence-actor-match.js';
import {
  ABSENCE_DEFAULT_VISIBLE_FIELDS,
  ABSENCE_EXCLUDE_FROM_SERVER_TREE,
  ABSENCE_FIELD_KEY_MAP,
  ABSENCE_FILTER_PRESETS,
  ABSENCE_REVERSE_KEY_MAP,
  absenceFilterDefs,
  absenceSubjectSearchText,
  narrowAbsences,
} from './absence-filter-fields.js';
import type { AbsenceViewState } from './absence-view-state.js';
import { buildSubjects, buildTimelineGroups } from './timeline-rows.js';
import { periodOf, type Timeline } from '../../../shared/ui/timeline/timeline-scale.js';
import { vacationDays, type VacationDays } from './vacation-days.js';

const NO_USERS: UserListItem[] = [];
const NO_ABSENCES: Absence[] = [];
/** Стабильная пустая карта состава ролей для предотвращения лишних пересчётов на каждом рендере. */
const EMPTY_ROLE_MEMBERS: ReadonlyMap<string, RoleMembers> = new Map();

/**
 * Данные графика отсутствий и всё, что из них выводится (#1097): сотрудники
 * и подразделения, записи за окно шкалы, область ведения зрителя, фильтры
 * строки инструментов и готовые группы строк. Фильтр по сотруднику смотрит
 * на ВСЕ его записи окна («у кого есть больничный»), а рисуются только
 * записи, прошедшие сужение (причина, статус, режим «График отпусков»).
 */
export function useAbsenceBoard(view: AbsenceViewState, timeline: Timeline, today: string) {
  const me = useAuthStore((state) => state.user);
  // Берём полный список сотрудников, чтобы в прошлых периодах не исчезали уволенные с отсутствиями.
  const usersQuery = useUsersList();
  const allUsers = usersQuery.data?.items ?? NO_USERS;
  const departments = useDepartmentsList();
  const filterDefs = useMemo(
    () => absenceFilterDefs(allUsers, departments),
    [allUsers, departments],
  );
  const toolbar = useFilterWorkspace({
    viewKey: 'absences.timeline',
    entity: 'absence',
    defs: filterDefs,
    builtinPresets: ABSENCE_FILTER_PRESETS,
    defaultVisibleFields: ABSENCE_DEFAULT_VISIBLE_FIELDS,
    excludeFromServerTree: ABSENCE_EXCLUDE_FROM_SERVER_TREE,
    fieldKeyMap: ABSENCE_FIELD_KEY_MAP,
    reverseKeyMap: ABSENCE_REVERSE_KEY_MAP,
  });
  const windowQuery = useAbsencesWindow(timeline.from, timeline.to, {
    filterTree: toolbar.serverFilter.filterTree,
    viewId: toolbar.serverFilter.viewId,
  });
  const absences = windowQuery.data?.items ?? NO_ABSENCES;
  // Счётчик дней отпуска считается за год, даже когда открыт месяц;
  // в масштабе «Год» это тот же запрос, что у графика (общий кэш).
  const year = periodOf('year', view.anchor);
  const yearQuery = useAbsencesWindow(year.from, year.to, { enabled: view.plan });
  const yearAbsences = yearQuery.data?.items;
  const scopeQuery = useAbsenceScope();

  const visibleUsers = useMemo(() => {
    const withAbsences = new Set(absences.map((item) => item.userId));
    if (view.plan && yearAbsences) {
      for (const item of yearAbsences) withAbsences.add(item.userId);
    }
    return allUsers.filter((user) => user.status === 'active' || withAbsences.has(user.id));
  }, [allUsers, absences, view.plan, yearAbsences]);

  const scope = useMemo<AbsenceViewerScope>(
    () => ({
      actorId: me?.id ?? '',
      all: scopeQuery.data?.all ?? false,
      subordinateIds: new Set(scopeQuery.data?.subordinateIds ?? []),
      canApprove: scopeQuery.data?.canApprove ?? false,
    }),
    [me?.id, scopeQuery.data],
  );

  // В режиме «График отпусков» фильтр другой причины (из localStorage) не должен давать пустые строки.
  const effectiveFilters = useMemo<FilterState>(
    () => (view.plan ? { ...toolbar.filters, absenceType: undefined } : toolbar.filters),
    [toolbar.filters, view.plan],
  );

  // Если в фильтрах «Сотрудник» или «Руководитель» выбраны роли — догружаем их состав для точного клиентского отбора строк.
  const canSeeOrg = (me?.permissions ?? []).includes(Permission.DIRECTORY_READ);
  const activeRoleIds = useMemo(() => collectActiveRoleIds(effectiveFilters), [effectiveFilters]);
  const roleDataList = useQueries({
    queries: canSeeOrg
      ? activeRoleIds.map((roleId) => ({
          queryKey: roleMembersKey(roleId),
          queryFn: () => fetchRoleMembers(roleId),
          staleTime: 30_000,
        }))
      : [],
    combine: (results) => results.map((r) => r.data),
  });
  const roleMembersByRoleId = useMemo(() => {
    if (!canSeeOrg || activeRoleIds.length === 0) return EMPTY_ROLE_MEMBERS;
    const map = new Map<string, RoleMembers>();
    activeRoleIds.forEach((roleId, idx) => {
      const data = roleDataList[idx];
      if (data) map.set(roleId, data);
    });
    return map.size > 0 ? map : EMPTY_ROLE_MEMBERS;
  }, [activeRoleIds, canSeeOrg, roleDataList]);

  const effectiveFilterDefs = useMemo(
    () =>
      absenceFilterDefs(visibleUsers, departments, {
        meId: me?.id,
        roleMembersByRoleId,
      }),
    [departments, me?.id, roleMembersByRoleId, visibleUsers],
  );

  const groups = useMemo(() => {
    // Сужаем записи до фильтрации строк, чтобы «Есть отсутствия» и связка причина+статус
    // никогда не показывали сотрудников с пустыми строками.
    const drawn = narrowAbsences(absences, effectiveFilters, view.plan);
    const baseSubjects = buildSubjects(visibleUsers, drawn);
    const serverOnlyActive =
      (toolbar.hasComplexTree || Boolean(toolbar.activeViewId)) &&
      Object.keys(effectiveFilters).length === 0;
    const subjects = serverOnlyActive
      ? baseSubjects.filter((s) => s.absences.length > 0)
      : baseSubjects;
    const matched = applyListFilters(
      subjects,
      effectiveFilterDefs,
      effectiveFilters,
      toolbar.query,
      absenceSubjectSearchText,
    );
    return buildTimelineGroups({
      subjects: matched,
      departments,
      timeline,
      today,
      noDepartmentLabel: ui.absences.noDepartment,
    });
  }, [
    visibleUsers,
    absences,
    effectiveFilterDefs,
    effectiveFilters,
    toolbar.query,
    toolbar.hasComplexTree,
    toolbar.activeViewId,
    view.plan,
    departments,
    timeline,
    today,
  ]);

  const shownTypes = useMemo(() => {
    const types = new Set<AbsenceType>();
    for (const group of groups) {
      for (const row of group.rows) for (const item of row.bars) types.add(item.absence.type);
    }
    return types;
  }, [groups]);

  const anchorYear = Number(view.anchor.slice(0, 4));
  const vacationByUser = useMemo(() => {
    if (!view.plan || !yearAbsences) return null;
    const result = new Map<string, VacationDays>();
    for (const subject of buildSubjects(visibleUsers, yearAbsences)) {
      result.set(subject.user.id, vacationDays(subject.absences, anchorYear));
    }
    return result;
  }, [view.plan, yearAbsences, visibleUsers, anchorYear]);

  const absenceById = useMemo(
    () => new Map(absences.map((absence) => [absence.id, absence] as const)),
    [absences],
  );

  return {
    users: allUsers,
    departments,
    scope,
    toolbar,
    filterDefs: effectiveFilterDefs,
    groups,
    shownTypes,
    vacationByUser,
    absenceById,
    /** Ссылка меняется с каждым обновлением записей окна (сигнал жестам). */
    absences,
    isLoading: usersQuery.isLoading || windowQuery.isLoading,
    /** Период перелистывается и сейчас на экране прошлые данные (`keepPreviousData`). */
    isFetching: windowQuery.isPlaceholderData,
    isError:
      usersQuery.isError ||
      windowQuery.isError ||
      scopeQuery.isError ||
      (view.plan && yearQuery.isError),
    refetch: () => {
      void usersQuery.refetch();
      void windowQuery.refetch();
      void scopeQuery.refetch();
      if (view.plan) void yearQuery.refetch();
    },
  };
}
