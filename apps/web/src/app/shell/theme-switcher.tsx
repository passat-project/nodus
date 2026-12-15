import { useState } from 'react';
import { Check, Moon, Palette, Sun } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import {
  COLOR_BACKDROPS,
  PHOTO_BACKDROPS,
  QUICK_PHOTO_BACKDROPS,
  type ColorBackdropDef,
  type PhotoBackdropDef,
} from '../../shared/lib/portal-themes.js';
import { useShellStore } from './shell-store.js';
import { ThemeMiniPreview, ThemeModeSegment } from './theme-preview.js';

/**
 * Переключатель темы и персонального фона портала в топбаре (#1566):
 * - клик открывает компактный Popover: сверху «Светлая / Тёмная», ниже 6 быстрых
 *   превью фона без обрезки подписей, снизу кнопка «Настроить темы»;
 * - «Настроить темы» открывает широкое окно по центру (`Dialog` 960px, 5 столбцов:
 *   2×5 пейзажей природы + 1×5 базовых спокойных тонов) с мгновенным предпросмотром.
 */
export function ThemeSwitcher() {
  const theme = useShellStore((s) => s.theme);
  const backdrop = useShellStore((s) => s.backdrop);
  const setBackdrop = useShellStore((s) => s.setBackdrop);
  const isDark = theme === 'dark';

  const [popoverOpen, setPopoverOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);

  const defaultTheme = COLOR_BACKDROPS[0]!;

  const renderColorCard = (item: ColorBackdropDef) => {
    const active = backdrop === item.id;
    const label = ui.appearance.themes[item.id].name;
    return (
      <button
        key={item.id}
        type="button"
        aria-pressed={active}
        onClick={() => setBackdrop(item.id)}
        className={cn(
          'group relative flex flex-col gap-1.5 rounded-xl border p-2 text-left transition-all',
          active
            ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
            : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
        )}
      >
        <ThemeMiniPreview background={isDark ? item.darkBg : item.lightBg} isDark={isDark} />
        <div className="flex items-center justify-between gap-1.5 px-0.5">
          <span className="text-label font-medium whitespace-nowrap text-foreground">{label}</span>
          {active ? (
            <span className="flex size-[16px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-[10px]" strokeWidth={2.5} />
            </span>
          ) : null}
        </div>
      </button>
    );
  };

  const renderPhotoCard = (photo: PhotoBackdropDef) => {
    const active = backdrop === photo.id;
    const label = ui.appearance.themes[photo.id].name;
    return (
      <button
        key={photo.id}
        type="button"
        aria-pressed={active}
        onClick={() => setBackdrop(photo.id)}
        className={cn(
          'group relative flex flex-col gap-1.5 rounded-xl border p-2 text-left transition-all',
          active
            ? 'border-primary bg-primary/8 ring-1 ring-primary/30'
            : 'border-border/80 bg-card hover:border-input hover:bg-accent/35',
        )}
      >
        <ThemeMiniPreview thumbUrl={photo.thumbUrl} isDark={isDark} />
        <div className="flex items-center justify-between gap-1.5 px-0.5">
          <span className="text-label font-medium whitespace-nowrap text-foreground">{label}</span>
          {active ? (
            <span className="flex size-[16px] shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-[10px]" strokeWidth={2.5} />
            </span>
          ) : null}
        </div>
      </button>
    );
  };

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={ui.topbar.appearance}
            title={ui.topbar.appearance}
            aria-expanded={popoverOpen}
            className={cn(
              'text-muted-foreground hover:bg-accent hover:text-foreground',
              popoverOpen && 'bg-accent text-foreground',
            )}
          >
            <span key={theme} className="flex animate-in duration-300 fade-in zoom-in-95">
              {theme === 'dark' ? <Moon /> : <Sun />}
            </span>
          </Button>
        </PopoverTrigger>

        <PopoverContent
          align="end"
          sideOffset={8}
          className="flex w-[320px] flex-col gap-3 rounded-xl border border-border bg-popover p-3 text-popover-foreground shadow-xl"
        >
          <ThemeModeSegment compact />

          <div className="flex flex-col gap-1.5">
            <span className="text-label-sm font-semibold tracking-wider text-muted-foreground uppercase">
              {ui.appearance.backdropSection}
            </span>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                aria-pressed={backdrop === 'default'}
                onClick={() => setBackdrop('default')}
                className={cn(
                  'relative flex flex-col gap-1 rounded-lg border p-1 text-center transition-all',
                  backdrop === 'default'
                    ? 'border-primary bg-primary/10 ring-1 ring-primary/30'
                    : 'border-border/70 hover:border-input hover:bg-accent/40',
                )}
                title={ui.appearance.themes.default.name}
              >
                <ThemeMiniPreview
                  background={isDark ? defaultTheme.darkBg : defaultTheme.lightBg}
                  isDark={isDark}
                  compact
                />
                <span className="text-[11px] font-medium whitespace-nowrap text-foreground">
                  {ui.appearance.themes.default.short}
                </span>
              </button>

              {QUICK_PHOTO_BACKDROPS.map((photo) => {
                const active = backdrop === photo.id;
                const meta = ui.appearance.themes[photo.id];
                return (
                  <button
                    key={photo.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setBackdrop(photo.id)}
                    className={cn(
                      'relative flex flex-col gap-1 rounded-lg border p-1 text-center transition-all',
                      active
                        ? 'border-primary bg-primary/10 ring-1 ring-primary/30'
                        : 'border-border/70 hover:border-input hover:bg-accent/40',
                    )}
                    title={meta.name}
                  >
                    <ThemeMiniPreview thumbUrl={photo.thumbUrl} isDark={isDark} compact />
                    <span className="text-[11px] font-medium whitespace-nowrap text-foreground">
                      {meta.short}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="default"
            onClick={() => {
              setPopoverOpen(false);
              setDialogOpen(true);
            }}
            className="w-full justify-center gap-2 text-foreground"
          >
            <Palette className="size-[16px] shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span className="optical-center">{ui.appearance.configureThemes}</span>
          </Button>
        </PopoverContent>
      </Popover>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="flex max-h-[86vh] w-[min(94vw,960px)] max-w-[960px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[960px]">
          <DialogHeader className="flex flex-row items-center justify-between gap-4 px-5 pt-4 pb-3 pr-12">
            <DialogTitle className="text-lg font-semibold">{ui.appearance.dialogTitle}</DialogTitle>
            <ThemeModeSegment />
          </DialogHeader>

          <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-3">
            <section className="flex flex-col gap-2">
              <span className="text-label font-semibold tracking-wider text-muted-foreground uppercase">
                {ui.appearance.sectionNature}
              </span>
              <div className="grid grid-cols-5 gap-2.5">{PHOTO_BACKDROPS.map(renderPhotoCard)}</div>
            </section>

            <section className="flex flex-col gap-2">
              <span className="text-label font-semibold tracking-wider text-muted-foreground uppercase">
                {ui.appearance.sectionCalm}
              </span>
              <div className="grid grid-cols-5 gap-2.5">{COLOR_BACKDROPS.map(renderColorCard)}</div>
            </section>
          </div>

          <DialogFooter className="px-5 py-3.5">
            <Button
              type="button"
              variant="default"
              size="default"
              onClick={() => setDialogOpen(false)}
            >
              {ui.appearance.done}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
