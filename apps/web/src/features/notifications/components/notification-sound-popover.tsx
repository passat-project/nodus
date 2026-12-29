import { useState } from 'react';
import { Check, Volume2, VolumeX, Zap } from 'lucide-react';
import { ui, type NotificationSoundPreset } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { Switch } from '@nodus/ui/components/switch';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  previewNotificationSound,
  syncNotificationSoundSettings,
} from '../../../shared/notifications/notification-sound.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import {
  useNotificationSettings,
  useUpdateNotificationSettings,
} from '../api/notifications-api.js';

/** Порядок встроенных мелодий уведомлений в поповере (#2017). */
const SOUND_PRESET_OPTIONS: readonly NotificationSoundPreset[] = [
  'nodus',
  'knock',
  'bamboo',
  'glass',
];

/**
 * Отдельная кнопка настроек звука уведомлений в шапке Центра (#2017):
 * стоит рядом с «Не беспокоить», управляет включением звука, выбором
 * фирменной мелодии с мгновенным прослушиванием и тестом срочного сигнала.
 * На мобильном (`< 768px`) открывается в нижней шторке (`AdaptiveSheet`).
 */
export function NotificationSoundPopover() {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const { data } = useNotificationSettings();
  const update = useUpdateNotificationSettings();
  const soundEnabled = data?.soundEnabled ?? true;
  const soundPreset: NotificationSoundPreset = data?.soundPreset ?? 'nodus';

  function handleSoundEnabledChange(checked: boolean): void {
    syncNotificationSoundSettings({
      soundEnabled: checked,
      soundPreset,
      customSound: data?.customSound ?? null,
    });
    update.mutate({ soundEnabled: checked });
  }

  function handlePresetSelect(preset: NotificationSoundPreset): void {
    syncNotificationSoundSettings({
      soundEnabled,
      soundPreset: preset,
      customSound: data?.customSound ?? null,
    });
    if (preset !== soundPreset) {
      update.mutate({ soundPreset: preset });
    }
    void previewNotificationSound(preset);
  }

  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={ui.notifications.soundTitle}
      title={ui.notifications.soundTitle}
      onClick={isMobile ? () => setSheetOpen(true) : undefined}
      className={cn(
        'text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-10',
        !soundEnabled && 'text-muted-foreground/60',
      )}
    >
      {soundEnabled ? (
        <Volume2 className="size-4" strokeWidth={1.75} />
      ) : (
        <VolumeX className="size-4" strokeWidth={1.75} />
      )}
    </Button>
  );

  const body = (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {!isMobile ? (
            <div className="text-sm font-medium text-foreground">{ui.notifications.soundTitle}</div>
          ) : null}
          <p className={cn('text-xs text-muted-foreground', !isMobile && 'mt-0.5')}>
            {ui.notifications.soundHint}
          </p>
        </div>
        <Switch
          checked={soundEnabled}
          disabled={update.isPending}
          onCheckedChange={handleSoundEnabledChange}
          aria-label={ui.notifications.soundTitle}
        />
      </div>

      {soundEnabled ? (
        <>
          <div className="flex flex-col gap-1">
            <div className="text-xs font-medium text-muted-foreground">
              {ui.notifications.soundPresetLabel}
            </div>
            <div
              role="radiogroup"
              aria-label={ui.notifications.soundPresetLabel}
              className="flex flex-col gap-0.5"
            >
              {SOUND_PRESET_OPTIONS.map((preset) => {
                const active = preset === soundPreset;
                return (
                  <button
                    key={preset}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => handlePresetSelect(preset)}
                    className={cn(
                      'flex h-8 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs transition-colors',
                      active
                        ? 'bg-accent font-medium text-foreground'
                        : 'text-foreground/85 hover:bg-accent/60 hover:text-foreground',
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        {active ? (
                          <Check className="size-[0.8rem] text-primary" strokeWidth={2} />
                        ) : (
                          <Volume2
                            className="size-[0.8rem] text-muted-foreground/70"
                            strokeWidth={1.75}
                          />
                        )}
                      </span>
                      <span>{ui.notifications.soundPresets[preset]}</span>
                    </span>
                    <span className="text-[11px] font-normal text-muted-foreground">
                      {ui.notifications.soundPresetHints[preset]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Отдельная строка проверки сигнала срочных уведомлений (молния). */}
          <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
            <div className="flex items-center gap-1.5 text-xs text-foreground">
              <Zap className="size-[0.8rem] shrink-0 text-primary" strokeWidth={1.75} />
              <span>{ui.notifications.soundUrgentLabel}</span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={ui.notifications.soundPreviewUrgent}
              onClick={() => void previewNotificationSound(soundPreset, { urgent: true })}
              className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              <Volume2 className="size-[0.8rem]" strokeWidth={1.75} />
              <span>{ui.notifications.soundPreview}</span>
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );

  if (isMobile) {
    return (
      <>
        {triggerButton}
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.notifications.soundTitle}
        >
          <div className="p-4">{body}</div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent align="end" className="w-[min(19rem,calc(100vw-1.5rem))] p-4">
        {body}
      </PopoverContent>
    </Popover>
  );
}
