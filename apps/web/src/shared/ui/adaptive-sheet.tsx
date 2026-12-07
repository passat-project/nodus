import { useEffect, useRef, useState, type ReactNode } from 'react';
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
/** Быстрый флик вниз (px/ms) закрывает шторку даже при коротком движении. */
const SWIPE_DISMISS_VELOCITY = 0.45;
/** Единая кривая закрытия листа (Vaul / iOS sheet). */
const SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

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
  /** Показывать ли затемняющий задник (`false` — для вложенной шторки поверх другой). */
  overlay?: boolean;
  /** Отключить внешний скролл тела, когда внутри есть собственный flex-скроллер. */
  noBodyScroll?: boolean;
}

/**
 * Мобильная шторка (Bottom Sheet, #1283) по канону NN/g и `nodus-ui-style`:
 * - в режиме `resizes-visual` внешняя кромка шторки закреплена на `bottom: 0` и не
 *   дёргается при выезде/скрытии клавиатуры, а скролл-тело поднимает активное поле;
 * - верхняя ручка-индикатор поддерживает плавный свайп вниз с учётом скорости (flick)
 *   и безопасный откат при `pointercancel`;
 * - явная кнопка закрытия `X`, `overscroll-behavior: contain`, `safe-area-inset-bottom`.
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
  overlay = true,
  noBodyScroll = false,
}: AdaptiveSheetProps) {
  const dragStartRef = useRef<{ y: number; time: number } | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [dragOffset, setDragOffset] = useState(0);
  const [swiped, setSwiped] = useState(false);

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => clearCloseTimer, []);

  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setSwiped(false);
      setDragOffset(0);
    }
  }

  /** Начало вертикального свайпа за верхнюю ручку. */
  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    clearCloseTimer();
    dragStartRef.current = { y: event.clientY, time: event.timeStamp };
    setDragOffset(0);
  };

  /** Отслеживание смещения пальца вниз (захват pointer только после начала свайпа). */
  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragStartRef.current) return;
    const delta = Math.max(0, event.clientY - dragStartRef.current.y);
    if (delta > 6 && !event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    setDragOffset(delta);
  };

  /** Откат при системной отмене касания (`pointercancel`) — шторка никогда не закрывается случайно. */
  const handlePointerCancel = () => {
    dragStartRef.current = null;
    setDragOffset(0);
  };

  /** Завершение свайпа: закрытие по дистанции или быстрому флику, иначе упругий возврат. */
  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start) return;
    dragStartRef.current = null;
    const dt = Math.max(1, event.timeStamp - start.time);
    const velocity = dragOffset / dt;
    const shouldClose =
      dragOffset >= SWIPE_DISMISS_PX || (dragOffset >= 32 && velocity >= SWIPE_DISMISS_VELOCITY);
    if (!shouldClose) {
      setDragOffset(0);
      return;
    }
    // Лист доезжает вниз от пальца по кривой iOS sheet и закрывается без повторной анимации.
    setSwiped(true);
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onOpenChange(false);
    }, 180);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        overlay={overlay}
        overlayClassName="bg-foreground/25 dark:bg-black/55"
        data-swiped={swiped ? '' : undefined}
        style={
          swiped
            ? {
                transform: 'translate3d(0, 100%, 0)',
                transition: `transform 190ms ${SHEET_EASE}`,
              }
            : dragOffset > 0
              ? { transform: `translate3d(0, ${dragOffset}px, 0)`, transition: 'none' }
              : undefined
        }
        className={cn(
          'flex max-h-[min(92dvh,calc(100dvh-max(env(safe-area-inset-top,0px),16px)))] flex-col gap-0 overflow-hidden rounded-t-2xl border-t border-border bg-popover p-0 text-popover-foreground overscroll-contain transition-transform duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]',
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
          onPointerCancel={handlePointerCancel}
        >
          <button
            type="button"
            data-sheet-handle=""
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

        {/* Прокручиваемое тело шторки (или flex-контейнер при собственном скроллере) */}
        <div
          data-mobile-form-body={noBodyScroll ? undefined : ''}
          className={cn(
            'min-h-0 flex-1 overscroll-contain [overflow-anchor:none]',
            noBodyScroll ? 'flex flex-col overflow-hidden' : 'overflow-y-auto',
          )}
        >
          {children}
        </div>

        {/* Опциональный липкий футер с учётом системного нижнего отступа */}
        {footer ? (
          <div className="shrink-0 border-t border-border bg-popover px-4 pt-3 pb-[max(env(safe-area-inset-bottom,0px),12px)]">
            {footer}
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
