import { ArrowRight } from 'lucide-react';
import { useNavigate } from '@tanstack/react-router';
import type { DashboardWidget } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import { chartToneVar, isInternalPortalPath, isSafeExternalHttpUrl } from './widget-icons.js';

type BannerConfig = Extract<DashboardWidget, { kind: 'banner' }>;

/** Текстовый корпоративный блок / баннер объявления (#1201, #1466). */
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
      className="flex h-full flex-col justify-between gap-2.5 overflow-y-auto rounded-lg border border-border/60 bg-muted/40 p-3"
      style={{ borderLeftWidth: 3, borderLeftColor: chartToneVar(widget.tone) }}
    >
      <p className="whitespace-pre-wrap text-sm leading-snug text-foreground/90">{widget.body}</p>
      {widget.actionLabel && widget.actionUrl ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={isEditing}
            onClick={handleAction}
          >
            {widget.actionLabel}
            <ArrowRight className="ml-1.5 size-4" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
