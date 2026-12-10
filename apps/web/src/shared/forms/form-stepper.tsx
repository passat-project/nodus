import { Check } from 'lucide-react';
import type { FormWindowWidth } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { cn } from '@nodus/ui/lib/utils';

import { SegmentedControl } from '../ui/segmented-control.js';

const f = ui.projectScheme.forms;

/**
 * Класс ширины и мобильного fullscreen для окна формы (#468 п.4–5):
 * широкое окно — до 1040px (достаточно для двухколоночного сплита «Состава проекта»),
 * на мобильном многостраничные и широкие окна занимают весь экран.
 */
export function dialogWidthClass(
  windowWidth: FormWindowWidth | undefined,
  multiPage = false,
): string {
  const mobileFull =
    windowWidth === 'wide' || multiPage
      ? 'max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:w-screen max-sm:max-w-none max-sm:rounded-none'
      : '';
  if (windowWidth === 'wide') {
    return cn('w-[min(1040px,calc(100vw-2rem))] max-w-[1040px] sm:max-w-[1040px]', mobileFull);
  }
  return cn('max-w-2xl sm:max-w-2xl', mobileFull);
}

/** Переключатель «Ширина окна: Обычное / Широкое» в шапке конструктора форм (#468 п.5). */
export function WindowWidthToggle({
  value,
  disabled,
  onChange,
}: {
  value: FormWindowWidth;
  disabled: boolean;
  onChange: (next: FormWindowWidth) => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <span className="text-xs text-muted-foreground">{f.windowWidth}</span>
      <SegmentedControl<FormWindowWidth>
        value={value}
        disabled={disabled}
        options={[
          { value: 'normal', label: f.windowWidthNormal },
          { value: 'wide', label: f.windowWidthWide },
        ]}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Шапка многостраничного окна (#468 п.4): показывает номер текущего шага и список
 * названий страниц. Пройденные страницы кликабельны для быстрого возврата без потери ввода.
 */
export function FormStepperHeader({
  pages,
  currentIndex,
  onSelectPage,
}: {
  pages: readonly { label?: string; title?: string }[];
  currentIndex: number;
  onSelectPage: (index: number) => void;
}) {
  if (pages.length <= 1) return null;
  const counter = f.stepCounter
    .replace('{current}', String(currentIndex + 1))
    .replace('{total}', String(pages.length));

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-5 pb-3">
      <nav className="flex flex-wrap items-center gap-1.5" aria-label={counter}>
        {pages.map((page, index) => {
          const isCurrent = index === currentIndex;
          const isPassed = index < currentIndex;
          const text = page.title ?? page.label ?? f.defaultFirstPage;
          return (
            <button
              key={`${text}:${index}`}
              type="button"
              disabled={!isPassed && !isCurrent}
              onClick={() => isPassed && onSelectPage(index)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                isCurrent && 'bg-primary text-primary-foreground',
                isPassed && 'bg-accent text-foreground hover:bg-accent/80',
                !isCurrent && !isPassed && 'bg-muted/60 text-muted-foreground',
              )}
            >
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-background/20 text-[11px] leading-none tabular-nums">
                {isPassed ? <Check className="size-3" strokeWidth={2.25} /> : index + 1}
              </span>
              <span className="optical-center">{text}</span>
            </button>
          );
        })}
      </nav>
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{counter}</span>
    </div>
  );
}

/** Диалог подтверждения закрытия окна с несохранённым вводом (#468 «Правила»). */
export function FormUnsavedCloseDialog({
  open,
  onStay,
  onDiscard,
}: {
  open: boolean;
  onStay: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onStay()}>
      <DialogContent className="max-w-sm" showCloseButton={false} aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{f.closeUnsavedTitle}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">{f.closeUnsavedText}</p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onStay}>
            {f.closeUnsavedCancel}
          </Button>
          <Button type="button" variant="destructive" onClick={onDiscard}>
            {f.closeUnsavedConfirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
