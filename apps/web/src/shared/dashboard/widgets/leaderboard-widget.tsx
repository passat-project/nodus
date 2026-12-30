import { ArrowUpRight } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type DashboardWidget, type WidgetQueryPayload } from '@nodus/contracts';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@nodus/ui/components/tooltip';
import { cn } from '@nodus/ui/lib/utils';

import { chartRowTone } from '../../ui/identity-tone.js';
import { PersonAvatar } from '../../ui/person-avatar.js';
import {
  findActiveFilterValue,
  getBuilderGroupFilterDimension,
  getMetricFilterDimension,
  type ActiveCrossFilter,
} from '../model/cross-filter.js';
import { formatDashboardValue } from './dashboard-value-format.js';
import { isInternalPortalPath } from './widget-icons.js';

type LeaderboardConfig = Extract<DashboardWidget, { kind: 'leaderboard' }>;
type LeaderboardPayload = Extract<WidgetQueryPayload, { kind: 'leaderboard' }>;

interface LeaderboardWidgetProps {
  widget: LeaderboardConfig;
  data: LeaderboardPayload;
  isEditing: boolean;
  crossFilters?: readonly ActiveCrossFilter[];
  onToggleCrossFilter?: (next: ActiveCrossFilter, multiSelect: boolean) => void;
}

/**
 * Рейтинг / Топ с горизонтальными полосами сравнения (#1201, #1466):
 * клик по строке включает Power BI кросс-фильтр, стрелка открывает карточку.
 */
export function LeaderboardWidget({
  widget,
  data,
  isEditing,
  crossFilters = [],
  onToggleCrossFilter,
}: LeaderboardWidgetProps) {
  const navigate = useNavigate();
  const max = Math.max(...data.rows.map((r) => r.value), 1);
  const filterDimension =
    widget.dataMode === 'builder'
      ? getBuilderGroupFilterDimension(
          widget.builderQuery?.groupBy?.field,
          widget.builderQuery?.entity,
        )
      : getMetricFilterDimension(widget.metric);
  const canCrossFilter = !isEditing && Boolean(filterDimension && onToggleCrossFilter);
  const activeKey = findActiveFilterValue(crossFilters, filterDimension);

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex h-full flex-col overflow-hidden">
        {data.warning === 'mixed_currencies' ? (
          <p role="status" className="mb-1 shrink-0 text-[11px] leading-tight text-warning">
            {ui.reports.builder.mixedCurrenciesWarning}
          </p>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto border-t border-border/70 pt-2.5 pr-0.5">
          {data.rows.map((row, idx) => {
            const pct = Math.max(4, Math.round((row.value / max) * 100));
            const hasLink = !isEditing && Boolean(row.linkTo && isInternalPortalPath(row.linkTo));
            const isSelected = activeKey !== null && row.id === activeKey;
            const isDimmed = activeKey !== null && row.id !== activeKey;
            const rowClickable = canCrossFilter || hasLink;

            const handleRowActivate = (multiSelect: boolean) => {
              if (canCrossFilter && filterDimension && onToggleCrossFilter) {
                onToggleCrossFilter(
                  {
                    dimension: filterDimension,
                    value: row.id,
                    label: row.label,
                    sourceWidgetId: widget.id,
                  },
                  multiSelect,
                );
                return;
              }
              if (hasLink && row.linkTo) {
                void navigate({ href: row.linkTo });
              }
            };

            const formattedValue = formatDashboardValue(
              row.value,
              row.valueFormat ?? data.valueFormat,
              row.unit ?? data.unit,
            );

            return (
              <Tooltip key={row.id}>
                <TooltipTrigger asChild>
                  <div
                    role={rowClickable ? 'button' : undefined}
                    tabIndex={rowClickable ? 0 : undefined}
                    aria-pressed={canCrossFilter ? isSelected : undefined}
                    onClick={
                      rowClickable ? (e) => handleRowActivate(e.ctrlKey || e.metaKey) : undefined
                    }
                    onKeyDown={
                      rowClickable
                        ? (e) => {
                            // Не перехватываем Enter/Space на вложенной кнопке «Открыть раздел» (#1939).
                            if (e.target !== e.currentTarget) return;
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleRowActivate(e.ctrlKey || e.metaKey);
                            }
                          }
                        : undefined
                    }
                    className={cn(
                      'rounded-lg px-2 py-1.5 transition-all',
                      rowClickable && 'cursor-pointer hover:bg-accent/50',
                      isSelected && 'bg-primary/10 ring-1 ring-primary/35',
                      isDimmed && 'opacity-40 hover:opacity-75',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        {row.user ? (
                          <PersonAvatar
                            name={row.user.displayName}
                            avatarUrl={row.user.avatarUrl}
                            className="size-6 shrink-0"
                            fallbackClass="text-[10px]"
                            decorative
                          />
                        ) : (
                          <span className="w-4 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                            {idx + 1}
                          </span>
                        )}
                        <span className="truncate text-body-xs font-medium text-foreground">
                          {row.label}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="font-mono text-xs font-semibold text-foreground tabular-nums">
                          {formattedValue}
                        </span>
                        {hasLink && canCrossFilter && row.linkTo ? (
                          <button
                            type="button"
                            title={ui.home.dashboard.openSection}
                            aria-label={ui.home.dashboard.openSection}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (row.linkTo) void navigate({ href: row.linkTo });
                            }}
                            className="flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                          >
                            <ArrowUpRight className="size-4" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className={cn('h-full rounded-full', chartRowTone(idx))}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-md whitespace-normal">
                  <span>
                    {row.label} —{' '}
                    <strong className="font-mono tabular-nums">{formattedValue}</strong>
                  </span>
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}
