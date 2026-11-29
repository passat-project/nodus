import { useMemo } from 'react';
import {
  ui,
  type Absence,
  type AbsenceType,
  type AbsenceViewerScope,
  type UserListItem,
} from '@nodus/contracts';

import { useDepartmentsList } from '../../../shared/api/departments-list.js';
import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useAuthStore } from '../../../shared/auth-store.js';
import { applyListFilters } from '../../../shared/views/list-filters.js';
import { useListToolbar } from '../../../shared/views/use-list-toolbar.js';
import { useAbsenceScope, useAbsencesWindow } from '../api/absences-api.js';
import {
  ABSENCE_FILTER_PRESETS,
  absenceFilterDefs,
  absenceSubjectSearchText,
  narrowAbsences,
} from './absence-filter-fields.js';
import type { AbsenceViewState } from './absence-view-state.js';
import { buildSubjects, buildTimelineGroups } from './timeline-rows.js';
import { periodOf, type Timeline } from './timeline-scale.js';
import { vacationDays, type VacationDays } from './vacation-days.js';

const NO_USERS: UserListItem[] = [];
const NO_ABSENCES: Absence[] = [];

/**
 * Данные графика отсутствий и всё, что из них выводится (#1097): сотрудники
 * и подразделения, записи за окно шкалы, область ведения зрителя, фильтры
 * строки инструментов и готовые группы строк. Фильтр по сотруднику смотрит
 * на ВСЕ его записи окна («у кого есть больничный»), а рисуются только
 * записи, прошедшие сужение (причина, статус, режим «График отпусков»).
 */
export function useAbsenceBoard(view: AbsenceViewState, timeline: Timeline, today: string) {
  const me = useAuthStore((state) => state.user);
  const usersQuery = useActiveUsersList();
  const users = usersQuery.data?.items ?? NO_USERS;
  const departments = useDepartmentsList();
  const windowQuery = useAbsencesWindow(timeline.from, timeline.to);
  const absences = windowQuery.data?.items ?? NO_ABSENCES;
  // Счётчик дней отпуска считается за год, даже когда открыт квартал или
  // месяц; в масштабе «Год» это тот же запрос, что у графика (общий кэш).
  const year = periodOf('year', view.anchor);
  const yearQuery = useAbsencesWindow(year.from, year.to, { enabled: view.plan });
  const scopeQuery = useAbsenceScope();
  const toolbar = useListToolbar('directory.absences', ABSENCE_FILTER_PRESETS);

  const scope = useMemo<AbsenceViewerScope>(
    () => ({
      actorId: me?.id ?? '',
      all: scopeQuery.data?.all ?? false,
      subordinateIds: new Set(scopeQuery.data?.subordinateIds ?? []),
    }),
    [me?.id, scopeQuery.data],
  );

  const filterDefs = useMemo(() => absenceFilterDefs(users, departments), [users, departments]);

  const groups = useMemo(() => {
    const matched = applyListFilters(
      buildSubjects(users, absences),
      filterDefs,
      toolbar.filters,
      toolbar.query,
      absenceSubjectSearchText,
    );
    const drawn = narrowAbsences(absences, toolbar.filters, view.plan);
    return buildTimelineGroups({
      subjects: buildSubjects(
        matched.map((subject) => subject.user),
        drawn,
      ),
      departments,
      timeline,
      today,
      noDepartmentLabel: ui.absences.noDepartment,
    });
  }, [
    users,
    absences,
    filterDefs,
    toolbar.filters,
    toolbar.query,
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

  const yearAbsences = yearQuery.data?.items;
  const anchorYear = Number(view.anchor.slice(0, 4));
  const vacationByUser = useMemo(() => {
    if (!view.plan || !yearAbsences) return null;
    const result = new Map<string, VacationDays>();
    for (const subject of buildSubjects(users, yearAbsences)) {
      result.set(subject.user.id, vacationDays(subject.absences, anchorYear));
    }
    return result;
  }, [view.plan, yearAbsences, users, anchorYear]);

  const absenceById = useMemo(
    () => new Map(absences.map((absence) => [absence.id, absence] as const)),
    [absences],
  );

  return {
    users,
    departments,
    scope,
    toolbar,
    filterDefs,
    groups,
    shownTypes,
    vacationByUser,
    absenceById,
    /** Ссылка меняется с каждым обновлением записей окна (сигнал жестам). */
    absences,
    isLoading: usersQuery.isLoading || windowQuery.isLoading,
    isError: usersQuery.isError || windowQuery.isError,
    refetch: () => {
      void usersQuery.refetch();
      void windowQuery.refetch();
    },
  };
}
