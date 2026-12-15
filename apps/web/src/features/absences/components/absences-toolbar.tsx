import { CalendarDays, ClipboardCheck, History, Plus, Settings } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useAbsenceCounters } from '../../../shared/api/absence-counters.js';
import { PriorityCountBadge } from '../../../shared/chat/priority-count-badge.js';
import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { FilterWorkspaceState } from '../../../shared/views/use-filter-workspace.js';
import type { DepartmentOption } from '../../../shared/api/departments-list.js';
import { AbsencesDepartmentMenu } from './absences-department-menu.js';
import {
  ABSENCE_FIELD_KEY_MAP,
  ABSENCE_FILTER_PRESETS,
  ABSENCE_REVERSE_KEY_MAP,
} from '../lib/absence-filter-fields.js';
import type { AbsenceSubject } from '../lib/timeline-rows.js';
import type { TimelineScale } from '../../../shared/ui/timeline/timeline-scale.js';

const SCALE_OPTIONS: readonly { value: TimelineScale; label: string }[] = [
  { value: 'day', label: ui.absences.scaleDay },
  { value: 'week', label: ui.absences.scaleWeek },
  { value: 'month', label: ui.absences.scaleMonth },
  { value: 'year', label: ui.absences.scaleYear },
];

/**
 * Шапка вкладки «Отсутствия» (#1097) — одна строка по стандарту журналов:
 * заголовок со счётчиком «кого сейчас нет», «Создать», поиск с панелью
 * фильтра (подразделение, причина, наличие отсутствий), справа — «Сегодня»,
 * масштаб периода и режим «График отпусков» (год, только трудовые отпуска,
 * счётчик дней у сотрудника).
 */
export function AbsencesToolbar({
  toolbar,
  filterDefs,
  departments,
  departmentId,
  onDepartment,
  scale,
  vacationPlan,
  onCreate,
  onToday,
  requestsOpen,
  onOpenRequests,
  historyOpen,
  onToggleHistory,
  canManageSettings,
  onOpenSettings,
  onScale,
  onVacationPlan,
}: {
  toolbar: FilterWorkspaceState;
  filterDefs: FilterFieldDef<AbsenceSubject>[];
  departments: readonly DepartmentOption[];
  /** Выбранный отдел (фильтр `department`); `null` — вся компания. */
  departmentId: string | null;
  onDepartment: (departmentId: string | null) => void;
  scale: TimelineScale;
  vacationPlan: boolean;
  onCreate: () => void;
  onToday: () => void;
  /** Открыто ли окно «Заявки». */
  requestsOpen: boolean;
  onOpenRequests: () => void;
  historyOpen: boolean;
  onToggleHistory: () => void;
  /** Видимость кнопки настроек `⚙` (`absence.manage` или `absence.approve`). */
  canManageSettings: boolean;
  onOpenSettings: () => void;
  onScale: (scale: TimelineScale) => void;
  onVacationPlan: (on: boolean) => void;
}) {
  const { data: counters } = useAbsenceCounters();
  return (
    <div className="@container flex h-14 shrink-0 items-center gap-3 pr-4 pl-6">
      <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
        {ui.absences.title}
      </h1>
      <ListToolbar
        className="min-w-0 flex-1 px-0"
        toolbar={toolbar}
        workspace={toolbar}
        defs={filterDefs}
        builtinPresets={ABSENCE_FILTER_PRESETS}
        fieldKeyMap={ABSENCE_FIELD_KEY_MAP}
        reverseKeyMap={ABSENCE_REVERSE_KEY_MAP}
        hiddenChips={['department']}
        left={
          // Закон кнопки создания: первой в строке, подпись всегда «Создать».
          <div className="flex shrink-0 items-center gap-2">
            <Button onClick={onCreate}>
              <Plus data-icon="inline-start" />
              {ui.common.create}
            </Button>
            <AbsencesDepartmentMenu
              departments={departments}
              value={departmentId}
              onChange={onDepartment}
            />
          </div>
        }
        right={
          <>
            {/* Единое окно «Заявки» с 4-уровневым счётчиком — как в Календаре (#1485). */}
            <Button
              variant={requestsOpen ? 'secondary' : 'ghost'}
              onClick={onOpenRequests}
              aria-label={ui.absences.requests.button}
              aria-pressed={requestsOpen}
              title={ui.absences.requests.button}
              data-absence-requests-trigger
            >
              <ClipboardCheck className="size-3.5" />
              <span className="hidden @min-[54rem]:inline">{ui.absences.requests.button}</span>
              <PriorityCountBadge unread={counters?.buckets} size="sm" />
            </Button>
            {/* Узкая шапка: подпись уступает место масштабу и режиму плана. */}
            <Button
              variant={historyOpen ? 'secondary' : 'ghost'}
              onClick={onToggleHistory}
              aria-label={ui.absences.historyOpen}
              aria-pressed={historyOpen}
              title={ui.absences.historyOpen}
            >
              <History className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              onClick={onToday}
              aria-label={ui.absences.today}
              title={ui.absences.today}
            >
              <CalendarDays className="size-3.5 @min-[62rem]:hidden" />
              <span className="hidden @min-[62rem]:inline">{ui.absences.today}</span>
            </Button>
            {/* Масштаб — выпадающий список (день/неделя/месяц/год). */}
            <Select value={scale} onValueChange={(next) => onScale(next as TimelineScale)}>
              <SelectTrigger className="ml-1 h-8 w-28 shrink-0" aria-label={ui.absences.scaleLabel}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                {SCALE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <label
              title={ui.absences.vacationPlanHint}
              className="ml-1 flex shrink-0 cursor-pointer items-center gap-2 text-xs text-secondary-foreground"
            >
              <Switch
                checked={vacationPlan}
                onCheckedChange={onVacationPlan}
                aria-label={ui.absences.vacationPlan}
              />
              <span className="hidden @min-[58rem]:inline">{ui.absences.vacationPlan}</span>
            </label>
            {canManageSettings ? (
              <Button
                variant="ghost"
                size="icon"
                onClick={onOpenSettings}
                aria-label={ui.absences.settings.button}
                title={ui.absences.settings.button}
                data-absence-settings-trigger
                className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <Settings className="size-3.5" />
              </Button>
            ) : null}
          </>
        }
      />
    </div>
  );
}
