import { useMemo, useState } from 'react';
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { ui, type DashboardCustomRange, type DashboardPeriod } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  formatRuDate,
  monthRange,
  parseCalendarSelection,
  stepCalendarRange,
  yearChoicesAround,
  yearRange,
} from './dashboard-period-calendar.js';

type PickerTab = 'presets' | 'month' | 'year';

const PRESET_OPTIONS: readonly DashboardPeriod[] = [
  'this_month',
  'prev_month',
  'this_year',
  'prev_year',
  '7d',
  '30d',
  '90d',
  '365d',
  'all',
];

interface DashboardPeriodPickerProps {
  globalPeriod: DashboardPeriod;
  customRange?: DashboardCustomRange;
  onPeriodChange: (period: DashboardPeriod) => void;
  onCustomRangeChange?: (range: DashboardCustomRange) => void;
}

/**
 * Выбор периода отчёта (#1616): быстрые пресеты, сетка календарных месяцев,
 * выбор года, произвольный интервал и мгновенное листание месяцев/годов стрелками `←/→`.
 */
export function DashboardPeriodPicker({
  globalPeriod,
  customRange,
  onPeriodChange,
  onCustomRangeChange,
}: DashboardPeriodPickerProps) {
  const currentYear = new Date().getFullYear();
  const parsed = useMemo(
    () => parseCalendarSelection(globalPeriod, customRange),
    [globalPeriod, customRange],
  );

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PickerTab>(() =>
    parsed?.kind === 'month' ? 'month' : parsed?.kind === 'year' ? 'year' : 'presets',
  );
  const [browseYear, setBrowseYear] = useState<number>(() =>
    parsed && 'year' in parsed ? parsed.year : currentYear,
  );

  const canSelectCalendar = Boolean(onCustomRangeChange);
  const activeCustomRange = globalPeriod === 'custom' ? customRange : undefined;

  /** При открытии поповера синхронизирует активную вкладку и год с актуальным периодом отчёта (#1616). */
  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen) {
      setTab(parsed?.kind === 'month' ? 'month' : parsed?.kind === 'year' ? 'year' : 'presets');
      setBrowseYear(parsed && 'year' in parsed ? parsed.year : currentYear);
    }
    setOpen(nextOpen);
  };

  const selectRange = (range: DashboardCustomRange, closeAfter = true) => {
    if (!onCustomRangeChange) return;
    if (globalPeriod !== 'custom') onPeriodChange('custom');
    onCustomRangeChange(range);
    if (closeAfter) setOpen(false);
  };

  const stepCalendar = (delta: -1 | 1) => {
    if (!onCustomRangeChange) return;
    const { nextYear, range } = stepCalendarRange(globalPeriod, parsed, delta);
    setBrowseYear(nextYear);
    selectRange(range, false);
  };

  const showStepArrows =
    canSelectCalendar &&
    (parsed?.kind === 'month' ||
      parsed?.kind === 'year' ||
      globalPeriod === 'this_month' ||
      globalPeriod === 'prev_month' ||
      globalPeriod === 'this_year' ||
      globalPeriod === 'prev_year');

  const triggerLabel = useMemo(() => {
    if (parsed?.kind === 'month') {
      const mName = ui.reports.filters.monthsFull[parsed.monthIndex] ?? '';
      return `${mName} ${parsed.year}`;
    }
    if (parsed?.kind === 'year') return `${parsed.year} ${ui.reports.filters.yearSuffix}`;
    if (parsed?.kind === 'custom')
      return `${formatRuDate(parsed.from)} – ${formatRuDate(parsed.to)}`;
    return ui.home.dashboard.periods[globalPeriod];
  }, [globalPeriod, parsed]);

  const yearChoices = useMemo(() => yearChoicesAround(currentYear), [currentYear]);

  return (
    <div className="inline-flex items-center gap-1">
      {showStepArrows ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={ui.reports.filters.prevPeriodAria}
          onClick={() => stepCalendar(-1)}
          className="size-6 rounded-full text-muted-foreground hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
        </Button>
      ) : null}

      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={ui.home.dashboard.inspector.fieldPeriod}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border/80 bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Calendar className="size-3 shrink-0 text-muted-foreground" />
            <span className="optical-center whitespace-nowrap tabular-nums">{triggerLabel}</span>
            <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-3">
          <div className="min-w-[17rem] space-y-3">
            {canSelectCalendar ? (
              <div className="grid grid-cols-3 gap-1 rounded-md bg-muted p-0.5">
                {(
                  [
                    { id: 'presets', label: ui.reports.filters.presetsTab },
                    { id: 'month', label: ui.reports.filters.selectMonth },
                    { id: 'year', label: ui.reports.filters.selectYear },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setTab(item.id)}
                    className={cn(
                      'h-7 rounded-sm px-2 text-xs font-medium transition-colors',
                      tab === item.id
                        ? 'bg-card text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span className="optical-center">{item.label}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {tab === 'presets' ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1">
                  {PRESET_OPTIONS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        onPeriodChange(p);
                        setOpen(false);
                      }}
                      className={cn(
                        'flex h-8 items-center rounded-md px-2.5 text-left text-xs font-medium transition-colors',
                        globalPeriod === p
                          ? 'bg-primary text-primary-foreground'
                          : 'text-foreground hover:bg-accent',
                      )}
                    >
                      <span className="optical-center whitespace-nowrap">
                        {ui.home.dashboard.periods[p]}
                      </span>
                    </button>
                  ))}
                </div>
                {canSelectCalendar ? (
                  <div className="space-y-1.5 pt-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      {ui.reports.filters.customRange}
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <Input
                        type="date"
                        aria-label={ui.reports.filters.from}
                        value={activeCustomRange?.from ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) return;
                          const prevTo = activeCustomRange?.to;
                          const nextTo = prevTo && prevTo >= val ? prevTo : val;
                          selectRange({ from: val, to: nextTo }, false);
                        }}
                        className="h-8 text-xs tabular-nums"
                      />
                      <Input
                        type="date"
                        aria-label={ui.reports.filters.to}
                        value={activeCustomRange?.to ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) return;
                          const prevFrom = activeCustomRange?.from;
                          const nextFrom = prevFrom && prevFrom <= val ? prevFrom : val;
                          selectRange({ from: nextFrom, to: val }, false);
                        }}
                        className="h-8 text-xs tabular-nums"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            {tab === 'month' && canSelectCalendar ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={ui.reports.filters.prevYearAria}
                    onClick={() => setBrowseYear((y) => y - 1)}
                    className="size-6"
                  >
                    <ChevronLeft className="size-4" />
                  </Button>
                  <span className="optical-center text-sm font-semibold tabular-nums">
                    {browseYear}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={ui.reports.filters.nextYearAria}
                    onClick={() => setBrowseYear((y) => y + 1)}
                    className="size-6"
                  >
                    <ChevronRight className="size-4" />
                  </Button>
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {ui.reports.filters.monthsShort.map((label, idx) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => selectRange(monthRange(browseYear, idx))}
                      className={cn(
                        'flex h-8 items-center justify-center rounded-md text-xs font-medium transition-colors',
                        parsed?.kind === 'month' &&
                          parsed.year === browseYear &&
                          parsed.monthIndex === idx
                          ? 'bg-primary text-primary-foreground'
                          : 'text-foreground hover:bg-accent',
                      )}
                    >
                      <span className="optical-center">{label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {tab === 'year' && canSelectCalendar ? (
              <div className="grid grid-cols-3 gap-1.5">
                {yearChoices.map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => {
                      setBrowseYear(y);
                      selectRange(yearRange(y));
                    }}
                    className={cn(
                      'flex h-8 items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors',
                      parsed?.kind === 'year' && parsed.year === y
                        ? 'bg-primary text-primary-foreground'
                        : 'text-foreground hover:bg-accent',
                    )}
                  >
                    <span className="optical-center">{y}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      {showStepArrows ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={ui.reports.filters.nextPeriodAria}
          onClick={() => stepCalendar(1)}
          className="size-6 rounded-full text-muted-foreground hover:text-foreground"
        >
          <ChevronRight className="size-4" />
        </Button>
      ) : null}
    </div>
  );
}
