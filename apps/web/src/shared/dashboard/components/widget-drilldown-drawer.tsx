import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, RefreshCw, X } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import { ui, type DrilldownRecord } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { cn } from '@nodus/ui/lib/utils';

import { DRAWER_WIDTH_OPACITY_TRANSITION, usePresenceValue } from '../../ui/panel/drawer-motion.js';
import { useDashboardRuntime, type DrilldownRequest } from '../model/dashboard-runtime.js';
import { isInternalPortalPath } from '../widgets/widget-icons.js';

interface WidgetDrilldownDrawerProps {
  request: DrilldownRequest | null;
  onClose: () => void;
}

/**
 * Выдвижная правая панель Drill-down «Показать записи» (Р10 #1466):
 * загружает реальные видимые записи под тем же RLS, что и виджет, и открывает
 * карточку сущности в стеке карточек по клику.
 */
export function WidgetDrilldownDrawer({ request, onClose }: WidgetDrilldownDrawerProps) {
  const runtime = useDashboardRuntime();
  const navigate = useNavigate();
  const open = request !== null;
  const shown = usePresenceValue(request);

  // Закрытие панели Drill-down по клавише Escape (стандарт доступности Nodus).
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, open]);

  const query = useQuery({
    queryKey: [
      'dashboard-drilldown',
      runtime.queryPrefix,
      request?.widget.id,
      request?.bucketKey ?? '',
      request?.seriesKey ?? '',
      JSON.stringify(request?.query ?? null),
    ] as const,
    queryFn: ({ signal }) =>
      runtime.drilldownWidget!(
        {
          query: request!.query,
          bucketKey: request!.bucketKey,
          seriesKey: request!.seriesKey,
          dimension: request!.dimension,
          limit: 30,
        },
        signal,
      ),
    enabled: Boolean(request && runtime.drilldownWidget),
    staleTime: 30_000,
  });

  const handleOpenRecord = (record: DrilldownRecord) => {
    if (runtime.onOpenEntityCard?.(record.entityKind, record.id, record.route) === true) {
      return;
    }
    if (record.route && isInternalPortalPath(record.route)) {
      void navigate({ href: record.route });
    }
  };

  return (
    <aside
      aria-label={ui.reports.drilldown.title}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'sticky top-2 z-20 shrink-0 overflow-hidden print:hidden',
        DRAWER_WIDTH_OPACITY_TRANSITION,
        open ? 'w-[380px] opacity-100' : 'pointer-events-none w-0 opacity-0',
      )}
    >
      {shown ? (
        <div className="node-panel flex max-h-[calc(100vh-140px)] w-[380px] flex-col overflow-hidden bg-card">
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-4">
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-foreground">{shown.title}</div>
              {query.data ? (
                <div className="text-[11px] text-muted-foreground">
                  {ui.reports.drilldown.totalFound}{' '}
                  <span className="font-mono font-medium text-foreground tabular-nums">
                    {query.data.total}
                  </span>
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.home.dashboard.inspector.close}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {query.isPending ? (
              <div className="space-y-2">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-14 animate-pulse rounded-lg bg-muted/60" />
                ))}
              </div>
            ) : query.isError ? (
              <div className="flex flex-col items-start gap-2 p-2 text-xs text-muted-foreground">
                <span>{ui.home.dashboard.loadingError}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void query.refetch()}
                >
                  <RefreshCw className="mr-1.5 size-4" />
                  {ui.home.dashboard.retry}
                </Button>
              </div>
            ) : !query.data || query.data.items.length === 0 ? (
              <p className="p-2 text-xs text-muted-foreground">{ui.reports.drilldown.empty}</p>
            ) : (
              <div className="space-y-1.5">
                {query.data.items.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleOpenRecord(item)}
                    className="group/item flex w-full items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/35 p-2.5 text-left transition-colors hover:border-input hover:bg-accent/55"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="truncate text-xs font-medium text-foreground">
                        {item.title}
                      </div>
                      {item.subtitle ? (
                        <div className="truncate text-[11px] text-muted-foreground">
                          {item.subtitle}
                        </div>
                      ) : null}
                      {item.meta ? (
                        <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {item.meta}
                        </div>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {item.badge ? <NodeChip tone="muted">{item.badge}</NodeChip> : null}
                      <ArrowUpRight className="size-4 text-muted-foreground opacity-0 transition-opacity group-hover/item:opacity-100" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </aside>
  );
}
