import { useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@nodus/ui/components/sheet';
import { cn } from '@nodus/ui/lib/utils';

/** Порог свайпа вниз (px), после которого шторка закрывается. */
const SWIPE_DISMISS_PX = 72;

export interface AdaptiveSheetProps {
  /** Управляет открытием шторки. */
  open: boolean;
  /** Колбэк изменения состояния открытия. */
  onOpenChange: (open: boolean) => void;
  /** Заголовок шторки (обязателен для доступности и понятного контекста). */
  title: ReactNode;
  /** Опциональное краткое описание под заголовком. */
  description?: ReactNode;
  /** Дополнительные контролы в шапке справа до крестика. */
  headerActions?: ReactNode;
  /** Содержимое шторки. */
  children: ReactNode;
  /** Опциональный липкий футер внизу шторки (вне скролла, с учётом safe-area). */
  footer?: ReactNode;
  /** Дополнительный класс на контейнер контента. */
  className?: string;
  /** Если true — скрывает текстовый заголовок визуально, оставляя его для скринридеров. */
  srOnlyTitle?: boolean;
}

/**
 * Мобильная шторка (Bottom Sheet, #1283) по канону NN/g и `nodus-ui-style`:
 * - `max-h-[92dvh]`, верхняя ручка-индикатор (интерактивная кнопка + свайп вниз),
 *   явная кнопка закрытия `X` (канон NN/g), `overscroll-behavior: contain`,
 *   учёт `safe-area-inset-bottom`;
 * - использует общий `@nodus/ui/components/sheet` (автоматическая интеграция с
 *   `modal-layers.ts`, фокус-трапом и Esc без новых зависимостей).
 */
export function AdaptiveSheet({
  open,
  onOpenChange,
  title,
  description,
  headerActions,
  children,
  footer,
  className,
  srOnlyTitle = false,
}: AdaptiveSheetProps) {
  const dragStartY = useRef<number | null>(null);
  const [dragOffset, setDragOffset] = useState(0);

  /** Начало вертикального свайпа за верхнюю ручку. */
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    dragStartY.current = event.clientY;
    setDragOffset(0);
  };

  /** Отслеживание смещения пальца вниз (захват pointer только после начала реального свайпа). */
  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartY.current === null) return;
    const delta = Math.max(0, event.clientY - dragStartY.current);
    if (delta > 6 && !event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setDragOffset(delta);
  };

  /** Завершение свайпа: закрытие при превышении порога или возврат на место. */
  const handlePointerEnd = () => {
    if (dragStartY.current === null) return;
    const shouldClose = dragOffset >= SWIPE_DISMISS_PX;
    dragStartY.current = null;
    if (!shouldClose) {
      setDragOffset(0);
      return;
    }
    // Лист доезжает вниз от пальца и закрывается без повторной анимации.
    setSwiped(true);
    window.setTimeout(() => onOpenChange(false), 170);
  };
  const [swiped, setSwiped] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setSwiped(false);
      setDragOffset(0);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        overlayClassName="bg-foreground/25 dark:bg-black/55"
        data-swiped={swiped ? '' : undefined}
        style={
          swiped
            ? {
                transform: 'translateY(100%)',
                transition: 'transform 170ms cubic-bezier(0.4, 0, 1, 1)',
              }
            : dragOffset > 0
              ? { transform: `translateY(${dragOffset}px)`, transition: 'none' }
              : undefined
        }
        className={cn(
          'flex max-h-[92dvh] flex-col gap-0 overflow-hidden rounded-t-2xl border-t border-border bg-card p-0 text-card-foreground overscroll-contain',
          !footer && 'pb-[max(env(safe-area-inset-bottom,0px),16px)]',
          className,
        )}
      >
        {/* Зона перетаскивания за верхнюю ручку */}
        <div
          className="flex shrink-0 touch-none items-center justify-center pt-2.5 pb-1"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
        >
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label={ui.mobile.sheet.dragHandleLabel}
            className="flex h-5 w-16 items-center justify-center rounded-full focus-visible:ring-1 focus-visible:ring-ring"
          >
            <span className="h-1 w-9 rounded-full bg-border" />
          </button>
        </div>

        {/* Шапка шторки с явным закрытием (канон NN/g) */}
        <SheetHeader
          className={cn(
            'flex shrink-0 flex-row items-center gap-2 border-b border-border px-4 pt-1 pb-3 text-left',
            srOnlyTitle && 'sr-only',
          )}
        >
          <div className="min-w-0 flex-1">
            <SheetTitle className="text-base font-semibold text-foreground">{title}</SheetTitle>
            {description ? (
              <SheetDescription className="mt-0.5 text-xs text-muted-foreground">
                {description}
              </SheetDescription>
            ) : null}
          </div>
          {headerActions ? (
            <div className="flex shrink-0 items-center gap-1">{headerActions}</div>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => onOpenChange(false)}
            aria-label={ui.common.close}
            className="size-11 shrink-0 text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-5" />
          </Button>
        </SheetHeader>

        {/* Прокручиваемое тело шторки */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>

        {/* Опциональный липкий футер с учётом системного нижнего отступа */}
        {footer ? (
          <div className="shrink-0 border-t border-border bg-card px-4 pt-3 pb-[max(env(safe-area-inset-bottom,0px),12px)]">
            {footer}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
