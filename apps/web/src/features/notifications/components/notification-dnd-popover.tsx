import { useState } from 'react';
import { BellOff, SlidersHorizontal } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { Label } from '@nodus/ui/components/label';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { WebPushToggle } from '../../../shared/ui/web-push-toggle.js';
import {
  useNotificationSettings,
  useUpdateNotificationSettings,
} from '../api/notifications-api.js';

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Настройки «Не беспокоить» в шапке Центра уведомлений (#1199):
 * на десктопе — компактный поповер, на мобильном (`< 768px`) — полноширинная
 * шторка снизу экрана (`AdaptiveSheet`, #1283).
 */
export function NotificationDndPopover() {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { data } = useNotificationSettings();
  const update = useUpdateNotificationSettings();
  const enabled = data?.dndEnabled ?? false;
  const start = data?.dndStart ?? '22:00';
  const end = data?.dndEnd ?? '08:00';

  function updateTime(field: 'dndStart' | 'dndEnd', value: string): void {
    if (!TIME_PATTERN.test(value)) return;
    update.mutate({ [field]: value });
  }

  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={ui.notifications.dndTitle}
      title={ui.notifications.dndTitle}
      onClick={isMobile ? () => setSheetOpen(true) : undefined}
      className={cn(
        'text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-10',
        enabled && 'text-warning hover:text-warning',
      )}
    >
      {enabled ? (
        <BellOff className="size-4" strokeWidth={1.75} />
      ) : (
        <SlidersHorizontal className="size-4" strokeWidth={1.75} />
      )}
    </Button>
  );

  const body = (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {!isMobile ? (
            <div className="text-sm font-medium text-foreground">{ui.notifications.dndTitle}</div>
          ) : null}
          <p className={cn('text-xs text-muted-foreground', !isMobile && 'mt-0.5')}>
            {ui.notifications.dndHint}
          </p>
        </div>
        <Switch
          checked={enabled}
          disabled={update.isPending}
          onCheckedChange={(checked) => update.mutate({ dndEnabled: checked })}
          aria-label={ui.notifications.dndTitle}
        />
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <div className="flex flex-col gap-1">
          <Label htmlFor="notification-dnd-start" className="text-xs text-muted-foreground">
            {ui.notifications.dndFrom}
          </Label>
          <Input
            id="notification-dnd-start"
            type="time"
            value={start}
            disabled={update.isPending}
            onChange={(event) => updateTime('dndStart', event.target.value)}
            className="h-9 font-mono text-xs tabular-nums md:h-8"
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="notification-dnd-end" className="text-xs text-muted-foreground">
            {ui.notifications.dndTo}
          </Label>
          <Input
            id="notification-dnd-end"
            type="time"
            value={end}
            disabled={update.isPending}
            onChange={(event) => updateTime('dndEnd', event.target.value)}
            className="h-9 font-mono text-xs tabular-nums md:h-8"
          />
        </div>
      </div>

      {/* Переключатель push-уведомлений устройства (показывается только при WEB_PUSH_ENABLED=true) */}
      <WebPushToggle variant="compact" />
    </div>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.sheet.dndTitle}
        >
          <div className="p-4">{body}</div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent align="end" className="w-[min(18rem,calc(100vw-1.5rem))] p-4">
        {body}
      </PopoverContent>
    </Popover>
  );
}
