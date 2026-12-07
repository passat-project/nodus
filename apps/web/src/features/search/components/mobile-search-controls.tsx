import { Loader2, Sparkles } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

/** Прозрачная зона нажатия 44px, сама необязательная команда — маленький чип. */
export function MobileSmartSearchChip({
  available,
  active,
  loading,
  onRun,
}: {
  available: boolean;
  active: boolean;
  loading: boolean;
  onRun: () => void;
}) {
  return (
    <div
      className="flex shrink-0 justify-center bg-popover px-3 pb-[max(env(safe-area-inset-bottom,0px),4px)]"
      data-mobile-keyboard-safe=""
    >
      <button
        type="button"
        data-testid="search-smart-button"
        aria-pressed={active}
        disabled={!available}
        onClick={onRun}
        title={available ? ui.search.mode.semanticTooltip : ui.search.mode.semanticUnavailable}
        className="group inline-flex min-h-11 items-center rounded-full px-1 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-55"
      >
        <span
          className={cn(
            'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium',
            active
              ? 'border-primary/35 bg-primary/10 text-primary'
              : 'border-border bg-muted/55 text-muted-foreground group-active:bg-accent',
          )}
        >
          {loading ? (
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
          ) : (
            <Sparkles className="size-3.5" aria-hidden />
          )}
          {ui.search.mode.semantic}
        </span>
      </button>
    </div>
  );
}
