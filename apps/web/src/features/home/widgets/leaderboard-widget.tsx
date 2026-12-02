import { useNavigate } from '@tanstack/react-router';
import type { DashboardWidget, WidgetQueryPayload } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { PersonAvatar } from '../../../shared/ui/person-avatar.js';
import { chartRowTone } from '../../../shared/ui/identity-tone.js';
import { isInternalPortalPath } from './widget-icons.js';

const numberFormatter = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });

type LeaderboardConfig = Extract<DashboardWidget, { kind: 'leaderboard' }>;
type LeaderboardPayload = Extract<WidgetQueryPayload, { kind: 'leaderboard' }>;

interface LeaderboardWidgetProps {
  widget: LeaderboardConfig;
  data: LeaderboardPayload;
  isEditing: boolean;
}

/**
 * Рейтинг / Топ с горизонтальными полосами сравнения (#1201): переработки,
 * списанные часы по сотрудникам, топ проектов или отделов.
 */
export function LeaderboardWidget({ data, isEditing }: LeaderboardWidgetProps) {
  const navigate = useNavigate();
  const max = Math.max(...data.rows.map((r) => r.value), 1);

  return (
    <div className="flex h-full flex-col gap-2.5 overflow-y-auto pr-0.5">
      {data.rows.map((row, idx) => {
        const pct = Math.max(4, Math.round((row.value / max) * 100));
        const clickable = !isEditing && Boolean(row.linkTo && isInternalPortalPath(row.linkTo));
        return (
          <div
            key={row.id}
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            onClick={() => {
              if (clickable && row.linkTo) void navigate({ href: row.linkTo });
            }}
            onKeyDown={(e) => {
              if (clickable && row.linkTo && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                void navigate({ href: row.linkTo });
              }
            }}
            className={cn(
              'rounded-lg px-2 py-1.5 transition-colors',
              clickable && 'cursor-pointer hover:bg-accent/50',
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
              <span className="shrink-0 font-mono text-xs font-semibold text-foreground tabular-nums">
                {numberFormatter.format(row.value)}
                {(row.unit ?? data.unit) ? ` ${row.unit ?? data.unit}` : ''}
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn('h-full rounded-full', chartRowTone(idx))}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
