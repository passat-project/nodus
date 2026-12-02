import { ArrowRight, ExternalLink } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import type { DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import {
  WIDGET_ICON_MAP,
  chartToneVar,
  isInternalPortalPath,
  isSafeExternalHttpUrl,
} from './widget-icons.js';

type QuickLinksConfig = Extract<DashboardWidget, { kind: 'quick_links' }>;
type BannerConfig = Extract<DashboardWidget, { kind: 'banner' }>;

/** Плитка быстрых ссылок и регламентов компании (#1201). */
export function QuickLinksWidget({
  widget,
  isEditing,
}: {
  widget: QuickLinksConfig;
  isEditing: boolean;
}) {
  const navigate = useNavigate();
  const colsClass =
    widget.columns === 1
      ? 'grid-cols-1'
      : widget.columns === 3
        ? 'grid-cols-3'
        : widget.columns === 4
          ? 'grid-cols-4'
          : 'grid-cols-2';

  const openUrl = (url: string) => {
    if (isEditing) return;
    if (isInternalPortalPath(url)) {
      void navigate({ href: url });
    } else if (isSafeExternalHttpUrl(url)) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className={cn('grid h-full auto-rows-max gap-2 overflow-y-auto pr-0.5', colsClass)}>
      {widget.items.map((item) => {
        const Icon = WIDGET_ICON_MAP[item.icon];
        const external = !isInternalPortalPath(item.url);
        return (
          <button
            key={item.id}
            type="button"
            disabled={isEditing}
            onClick={() => openUrl(item.url)}
            className={cn(
              'flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-2.5 text-left transition-colors',
              !isEditing && 'hover:border-input hover:bg-accent/60',
            )}
          >
            <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-card text-primary">
              <Icon className="size-3.5" strokeWidth={1.75} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1 text-body-xs font-medium text-foreground">
                <span className="truncate">{item.label}</span>
                {external ? (
                  <ExternalLink className="size-3 shrink-0 text-muted-foreground" />
                ) : null}
              </span>
              {item.description ? (
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {item.description}
                </span>
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Текстовый корпоративный блок / баннер объявления (#1201). */
export function BannerWidget({ widget, isEditing }: { widget: BannerConfig; isEditing: boolean }) {
  const navigate = useNavigate();

  const handleAction = () => {
    if (isEditing || !widget.actionUrl) return;
    if (isInternalPortalPath(widget.actionUrl)) {
      void navigate({ href: widget.actionUrl });
    } else if (isSafeExternalHttpUrl(widget.actionUrl)) {
      window.open(widget.actionUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      className="flex h-full flex-col justify-between gap-3 rounded-lg border border-border/60 bg-muted/40 p-3.5"
      style={{ borderLeftWidth: 3, borderLeftColor: chartToneVar(widget.tone) }}
    >
      <p className="whitespace-pre-wrap text-sm leading-relaxed text-foreground/90">
        {widget.body}
      </p>
      {widget.actionLabel && widget.actionUrl ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isEditing}
            onClick={handleAction}
          >
            {widget.actionLabel}
            <ArrowRight className="ml-1.5 size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
