import { CalendarDays, Plus } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Switch } from '@nodus/ui/components/switch';

import type { FilterFieldDef } from '../../../shared/views/list-filters.js';
import { ListToolbar } from '../../../shared/views/list-toolbar.js';
import type { ListToolbarState } from '../../../shared/views/use-list-toolbar.js';
import { SEGMENTED_ACTIVE_TONAL, SegmentedControl } from '../../../shared/ui/segmented-control.js';
import { ABSENCE_FILTER_PRESETS } from '../lib/absence-filter-fields.js';
import type { AbsenceSubject } from '../lib/timeline-rows.js';
import type { TimelineScale } from '../lib/timeline-scale.js';

const SCALE_OPTIONS: readonly { value: TimelineScale; label: string }[] = [
  { value: 'month', label: ui.absences.scaleMonth },
  { value: 'quarter', label: ui.absences.scaleQuarter },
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
  absentNow,
  toolbar,
  filterDefs,
  scale,
  vacationPlan,
  onCreate,
  onToday,
  onScale,
  onVacationPlan,
}: {
  absentNow: number;
  toolbar: ListToolbarState;
  filterDefs: FilterFieldDef<AbsenceSubject>[];
  scale: TimelineScale;
  vacationPlan: boolean;
  onCreate: () => void;
  onToday: () => void;
  onScale: (scale: TimelineScale) => void;
  onVacationPlan: (on: boolean) => void;
}) {
  return (
    <div className="@container flex h-14 shrink-0 items-center gap-3 pr-4 pl-6">
      <h1 className="shrink-0 text-xl font-semibold text-balance text-foreground">
        {ui.absences.title}
      </h1>
      {/* Счётчик «кого сейчас нет» — плашка при заголовке: число без подписи
          читалось бы как часть названия раздела. */}
      <span
        title={ui.absences.absentNow(absentNow)}
        className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 font-mono text-label-sm text-muted-foreground tabular-nums"
      >
        {absentNow}
      </span>
      <ListToolbar
        className="min-w-0 flex-1 px-0"
        toolbar={toolbar}
        defs={filterDefs}
        builtinPresets={ABSENCE_FILTER_PRESETS}
        left={
          // Закон кнопки создания: первой в строке, подпись всегда «Создать».
          <Button onClick={onCreate}>
            <Plus data-icon="inline-start" />
            {ui.common.create}
          </Button>
        }
        right={
          <>
            {/* Узкая шапка: подпись уступает место масштабу и режиму плана. */}
            <Button variant="ghost" onClick={onToday} aria-label={ui.absences.today}>
              <CalendarDays className="size-3.5 @min-[56rem]:hidden" />
              <span className="hidden @min-[56rem]:inline">{ui.absences.today}</span>
            </Button>
            {/* Узкая шапка: масштаб переезжает в меню подписи периода. */}
            <SegmentedControl
              value={scale}
              options={SCALE_OPTIONS}
              onChange={onScale}
              ariaLabel={ui.absences.scaleLabel}
              activeClassName={SEGMENTED_ACTIVE_TONAL}
              layout="grid"
              className="ml-1 hidden shrink-0 @min-[58rem]:grid"
            />
            <label
              title={ui.absences.vacationPlanHint}
              className="ml-1 flex shrink-0 cursor-pointer items-center gap-2 text-xs text-secondary-foreground"
            >
              <Switch
                checked={vacationPlan}
                onCheckedChange={onVacationPlan}
                aria-label={ui.absences.vacationPlan}
              />
              {ui.absences.vacationPlan}
            </label>
          </>
        }
      />
    </div>
  );
}
