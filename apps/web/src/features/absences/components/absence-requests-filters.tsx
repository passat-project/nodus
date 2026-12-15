import { Search, X } from 'lucide-react';
import {
  PLANNABLE_ABSENCE_TYPES,
  ui,
  type AbsenceCounters,
  type AbsenceRequestsRange,
  type AbsenceRequestsStatusFilter,
  type AbsenceRequestsTab,
  type PlannableAbsenceType,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';

import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { PriorityCountBadge } from '../../../shared/chat/priority-count-badge.js';
import {
  SEGMENTED_ACTIVE_TONAL,
  SEGMENTED_INNER_RADIUS,
  SEGMENTED_OUTER_RADIUS,
  SEGMENTED_PADDING,
  SegmentedControl,
} from '../../../shared/ui/segmented-control.js';

const ALL_VALUE = '__all__';
const NO_DEPT_VALUE = 'no-department';

/** Опции диапазона срочности/дат в фильтре окна «Заявки». */
const RANGE_OPTIONS: readonly { value: AbsenceRequestsRange; label: string }[] = [
  { value: 'urgent', label: ui.absences.requests.rangeUrgent },
  { value: 'week', label: ui.absences.requests.rangeWeek },
  { value: 'month', label: ui.absences.requests.rangeMonth },
  { value: 'all', label: ui.absences.requests.rangeAll },
];

/** Опции фильтра статуса во вкладке «Входящие». */
const INBOX_STATUS_OPTIONS: readonly { value: AbsenceRequestsStatusFilter; label: string }[] = [
  { value: 'planned', label: ui.absences.requests.statusPlanned },
  { value: 'confirmed', label: ui.absences.requests.statusConfirmed },
  { value: 'rejected', label: ui.absences.requests.statusRejected },
  { value: 'all', label: ui.absences.requests.statusAll },
];

/** Опции фильтра статуса во вкладке «Мои» (по умолчанию «Активные»). */
const MINE_STATUS_OPTIONS: readonly { value: AbsenceRequestsStatusFilter; label: string }[] = [
  { value: 'active', label: ui.absences.requests.statusActive },
  { value: 'planned', label: ui.absences.requests.statusPlanned },
  { value: 'confirmed', label: ui.absences.requests.statusConfirmed },
  { value: 'rejected', label: ui.absences.requests.statusRejected },
  { value: 'all', label: ui.absences.requests.statusAll },
];

export interface AbsenceRequestsFiltersProps {
  /** Доступна ли вкладка «Входящие» (право `absence.approve`). */
  canApprove: boolean;
  /** Текущая вкладка (`inbox` или `mine`). */
  tab: AbsenceRequestsTab;
  onTabChange: (tab: AbsenceRequestsTab) => void;
  /** Текущие счётчики для бейджей на вкладках. */
  counters: AbsenceCounters | undefined;
  /** Фильтр диапазона дат/срочности. */
  range: AbsenceRequestsRange;
  onRangeChange: (range: AbsenceRequestsRange) => void;
  /** Фильтр статуса заявок. */
  status: AbsenceRequestsStatusFilter;
  onStatusChange: (status: AbsenceRequestsStatusFilter) => void;
  /** Поиск по ФИО сотрудника (только на вкладке `inbox`). */
  search: string;
  onSearchChange: (search: string) => void;
  /** Фильтр подразделения (`null` = все, `'no-department'` = без отдела; только `inbox`). */
  departmentId: string | null;
  onDepartmentChange: (departmentId: string | null) => void;
  /** Фильтр причины отсутствия (`null` = все; только `inbox`). */
  type: PlannableAbsenceType | null;
  onTypeChange: (type: PlannableAbsenceType | null) => void;
  /** Справочник подразделений компании. */
  departments: readonly DepartmentOption[];
}

/**
 * Верхняя панель вкладок и фильтров окна «Заявки на отсутствия» (#1485):
 * - для согласующего (`canApprove`) — концентрический переключатель «Входящие | Мои»
 *   с `PriorityCountBadge` на каждой вкладке;
 * - общая полоса диапазона (`Срочно / Неделя / Месяц / Все`) и `Select` статуса;
 * - на вкладке «Входящие» дополнительно поиск по ФИО, подразделение и причина.
 */
export function AbsenceRequestsFilters({
  canApprove,
  tab,
  onTabChange,
  counters,
  range,
  onRangeChange,
  status,
  onStatusChange,
  search,
  onSearchChange,
  departmentId,
  onDepartmentChange,
  type,
  onTypeChange,
  departments,
}: AbsenceRequestsFiltersProps) {
  const t = ui.absences.requests;
  const statusOptions = tab === 'mine' ? MINE_STATUS_OPTIONS : INBOX_STATUS_OPTIONS;

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 px-5 pb-2.5">
      {canApprove ? (
        <div
          role="radiogroup"
          aria-label={t.title}
          className="grid w-full grid-cols-2 border border-border"
          style={{ borderRadius: SEGMENTED_OUTER_RADIUS, padding: SEGMENTED_PADDING }}
        >
          {(
            [
              { value: 'inbox', label: t.tabInbox, unread: counters?.inbox },
              { value: 'mine', label: t.tabMine, unread: counters?.mine },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={tab === option.value}
              data-requests-tab={option.value}
              onClick={() => onTabChange(option.value)}
              style={{ borderRadius: SEGMENTED_INNER_RADIUS }}
              className={cn(
                'inline-flex h-[1.8rem] min-w-0 items-center justify-center gap-1.5 px-2.5 optical-center text-xs font-medium transition-colors',
                tab === option.value
                  ? SEGMENTED_ACTIVE_TONAL
                  : 'text-muted-foreground hover:bg-accent',
              )}
            >
              <span className="truncate">{option.label}</span>
              <PriorityCountBadge unread={option.unread} size="xs" />
            </button>
          ))}
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <SegmentedControl
          value={range}
          options={RANGE_OPTIONS}
          onChange={onRangeChange}
          size="md"
          activeClassName={SEGMENTED_ACTIVE_TONAL}
          ariaLabel={t.rangeAll}
        />

        <Select
          value={status}
          onValueChange={(next) => onStatusChange(next as AbsenceRequestsStatusFilter)}
        >
          <SelectTrigger className="h-8 w-36 text-xs" aria-label={ui.absences.fieldStatus}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {statusOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {tab === 'inbox' ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-44 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              className="h-8 pr-7 pl-8 text-xs"
            />
            {search ? (
              <button
                type="button"
                aria-label={ui.filters.reset}
                onClick={() => onSearchChange('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>

          <Select
            value={departmentId ?? ALL_VALUE}
            onValueChange={(next) => onDepartmentChange(next === ALL_VALUE ? null : next)}
          >
            <SelectTrigger className="h-8 w-44 text-xs" aria-label={ui.absences.departmentMenu}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={ALL_VALUE}>{ui.absences.allDepartments}</SelectItem>
              <SelectItem value={NO_DEPT_VALUE}>{ui.absences.noDepartment}</SelectItem>
              {departments.map((dept) => (
                <SelectItem key={dept.id} value={dept.id}>
                  {dept.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select
            value={type ?? ALL_VALUE}
            onValueChange={(next) =>
              onTypeChange(next === ALL_VALUE ? null : (next as PlannableAbsenceType))
            }
          >
            <SelectTrigger className="h-8 w-40 text-xs" aria-label={ui.absences.fieldType}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectItem value={ALL_VALUE}>{t.allTypes}</SelectItem>
              {PLANNABLE_ABSENCE_TYPES.map((itemType) => (
                <SelectItem key={itemType} value={itemType}>
                  {ui.absences.types[itemType]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
    </div>
  );
}
