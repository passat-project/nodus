import { Wrench } from 'lucide-react';
import type { ReactNode } from 'react';
import { ui, type Resource } from '@nodus/contracts';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@nodus/ui/components/hover-card';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTimeShort } from '../../../../shared/lib/format.js';

/**
 * Карточка характеристик ресурса при наведении (`HoverCard`, #470):
 * позволяет держать строку ресурса на Ганте компактной в 1 строчку (вровень с полосой),
 * при этом показывая полные характеристики, описание, ответственного, пул и статус ТО.
 */
export function ResourceHoverCard({
  resource,
  dotClassName,
  children,
}: {
  resource: Resource;
  dotClassName: string;
  children: ReactNode;
}) {
  const t = ui.calendar.resources;
  const hasDetails = Boolean(
    resource.subtitle ||
    resource.description ||
    resource.owner ||
    resource.quantity > 1 ||
    resource.status === 'maintenance',
  );
  if (!hasDetails) return <>{children}</>;

  return (
    <HoverCard openDelay={250} closeDelay={100}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent side="right" align="start" className="w-72">
        <div className="flex flex-col gap-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', dotClassName)} aria-hidden />
              <span className="truncate text-sm font-semibold text-foreground">
                {resource.name}
              </span>
            </div>
            {resource.status === 'maintenance' ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
                <Wrench className="size-3" />
                {t.statusMaintenanceShort}
              </span>
            ) : null}
          </div>

          {resource.subtitle ? (
            <p className="text-xs font-medium text-secondary-foreground">{resource.subtitle}</p>
          ) : null}
          {resource.description ? (
            <p className="text-xs text-muted-foreground">{resource.description}</p>
          ) : null}

          {resource.owner || resource.quantity > 1 || resource.status === 'maintenance' ? (
            <div className="flex flex-col gap-1 border-t border-border/60 pt-2 text-xs text-muted-foreground">
              {resource.owner ? (
                <div className="flex items-center justify-between gap-2">
                  <span>{t.ownerLabel}</span>
                  <span className="truncate font-medium text-foreground">
                    {resource.owner.displayName}
                  </span>
                </div>
              ) : null}
              {resource.quantity > 1 ? (
                <div className="flex items-center justify-between gap-2">
                  <span>{t.quantityUnits(resource.quantity)}</span>
                  <span className="font-mono font-medium text-foreground tabular-nums">
                    {t.availableOf(resource.availableNow, resource.quantity)}
                  </span>
                </div>
              ) : null}
              {resource.status === 'maintenance' &&
              (resource.statusReason || resource.unavailableUntil) ? (
                <div className="text-warning">
                  {resource.statusReason ? <span>{resource.statusReason}</span> : null}
                  {resource.unavailableUntil ? (
                    <span className="ml-1 font-mono tabular-nums">
                      ({t.unavailableUntilLabel(formatDateTimeShort(resource.unavailableUntil))})
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
