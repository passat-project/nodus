import { useEffect } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Dialog, DialogContent, DialogTitle } from '@nodus/ui/components/dialog';

export interface LightboxSlide {
  readonly id: string;
  readonly src: string;
  readonly caption?: string;
}

interface MediaLightboxProps {
  slides: readonly LightboxSlide[];
  index: number | null;
  onIndexChange: (next: number | null) => void;
}

/**
 * Полноэкранный лайтбокс для просмотра изображений и корпоративных галерей (#1466).
 * Поддерживает клавиатурную навигацию `←` / `→` и закрытие по `Esc`.
 */
export function MediaLightbox({ slides, index, onIndexChange }: MediaLightboxProps) {
  const open = index !== null && slides[index] !== undefined;
  const active = index !== null ? slides[index] : null;
  const canStep = slides.length > 1;

  useEffect(() => {
    if (!open || index === null || !canStep) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        onIndexChange((index - 1 + slides.length) % slides.length);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        onIndexChange((index + 1) % slides.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [canStep, index, onIndexChange, open, slides.length]);

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onIndexChange(null)}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[92vh] max-w-[min(92vw,1180px)] flex-col gap-3 border-border bg-card p-3 sm:max-w-[min(92vw,1180px)]"
      >
        <div className="flex items-center justify-between gap-2">
          <DialogTitle className="truncate text-sm font-medium text-foreground">
            {active?.caption || ui.home.dashboard.catalog.kinds.media.name}
          </DialogTitle>
          <div className="flex items-center gap-2">
            {canStep && index !== null ? (
              <span className="font-mono text-xs text-muted-foreground tabular-nums">
                {index + 1} / {slides.length}
              </span>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={ui.reports.media.lightboxClose}
              onClick={() => onIndexChange(null)}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>

        {active ? (
          <div className="relative flex min-h-[260px] flex-1 items-center justify-center overflow-hidden rounded-lg bg-muted/40">
            <img
              src={active.src}
              alt={active.caption ?? ''}
              referrerPolicy="no-referrer"
              className="max-h-[76vh] max-w-full object-contain"
            />
            {canStep && index !== null ? (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={ui.reports.media.lightboxPrev}
                  onClick={() => onIndexChange((index - 1 + slides.length) % slides.length)}
                  className="absolute left-2 bg-card/85 backdrop-blur-xs hover:bg-card"
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={ui.reports.media.lightboxNext}
                  onClick={() => onIndexChange((index + 1) % slides.length)}
                  className="absolute right-2 bg-card/85 backdrop-blur-xs hover:bg-card"
                >
                  <ChevronRight className="size-4" />
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
