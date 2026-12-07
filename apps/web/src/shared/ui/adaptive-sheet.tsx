import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ui } from '@nodus/contracts';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@nodus/ui/components/sheet';
import { cn } from '@nodus/ui/lib/utils';

import { resolveSheetSwipeAction } from '../lib/mobile-sheet-swipe-policy.js';

/** Единая кривая закрытия листа (Vaul / iOS sheet). */
const SHEET_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';

/** Проверяет, прокручен ли какой-либо потомок шторки ниже начала (тогда свайп вниз скроллит список). */
function scrolledInside(target: EventTarget | null, root: HTMLElement | null): boolean {
  if (!(target instanceof Element) || !root) return false;
  for (let el: Element | null = target; el && el !== root.parentElement; el = el.parentElement) {
    if (el.scrollTop > 0) return true;
  }
  return false;
}

export interface AdaptiveSheetProps {
  /** Управляет открытием шторки. */
  open: boolean;
  /** Колбэк изменения состояния открытия. */
  onOpenChange: (open: boolean) => void;
  /** Заголовок шторки (обязателен для доступности и понятного контекста). */
  title: ReactNode;
  /** Опциональное краткое описание под заголовком. */
  description?: ReactNode;
  /** Дополнительные контролы в шапке справа. */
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
 * Мобильная шторка (Bottom Sheet, #1283) по канону iOS HIG / Material 3 / `nodus-ui-style`:
 * - внешняя кромка закреплена на `bottom: 0` и не дёргается при клавиатуре;
 * - закрывается свайпом вниз из ЛЮБОГО места шторки (если скролл в начале) и за верхнюю ручку,
 *   а также системной кнопкой «Назад» и тапом по затемнению — без лишнего крестика `X` в шапке;
 * - учитывает скорость жеста (flick), безопасный откат при `pointercancel` / `touchcancel`
 *   и `safe-area-inset-bottom`.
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
  const contentRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    y: number;
    originY: number;
    lastY: number;
    lastStepDy: number;
    time: number;
    dy: number;
    active: boolean;
    pointerId: number | null;
  } | null>(null);
  const closeTimerRef = useRef<number | null>(null);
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
    }
  }

  /** Сброс/возврат шторки в исходное положение. */
  const snapBack = () => {
    const el = contentRef.current;
    if (!el) return;
    el.style.transition = `transform 220ms ${SHEET_EASE}`;
    el.style.transform = '';
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (contentRef.current && !dragRef.current?.active) {
        contentRef.current.style.transition = '';
      }
    }, 230);
  };

  /** Старт жеста закрытия (из любого места шторки при scrollTop === 0 или за верхнюю шапку). */
  const beginDrag = (
    clientY: number,
    timeStamp: number,
    target: EventTarget | null,
    pointerId: number | null,
    fromHandle = false,
  ) => {
    const el = contentRef.current;
    if (!el) return;
    if (
      !fromHandle &&
      target instanceof Element &&
      target.closest('input, textarea, [contenteditable="true"], [role="slider"]')
    ) {
      return;
    }
    const nearTop = fromHandle || clientY - el.getBoundingClientRect().top < 64;
    if (!nearTop && scrolledInside(target, el)) return;
    clearCloseTimer();
    dragRef.current = {
      y: clientY,
      originY: clientY,
      lastY: clientY,
      lastStepDy: 0,
      time: timeStamp,
      dy: 0,
      active: false,
      pointerId,
    };
  };

  /** Обновление позиции листа за пальцем напрямую через DOM (60fps без ре-рендеров). */
  const updateDrag = (clientY: number, timeStamp: number) => {
    const drag = dragRef.current;
    const el = contentRef.current;
    if (!drag || !el) return;
    const rawDy = clientY - drag.y;
    if (!drag.active) {
      if (rawDy < -6) {
        dragRef.current = null;
        return;
      }
      if (rawDy < 8) return;
      drag.active = true;
      drag.originY = clientY;
      drag.lastY = clientY;
      drag.lastStepDy = 0;
      drag.time = timeStamp;
      el.style.transition = 'none';
    }
    drag.lastStepDy = clientY - drag.lastY;
    drag.lastY = clientY;
    drag.dy = Math.max(0, clientY - drag.originY);
    el.style.transform = `translate3d(0, ${drag.dy}px, 0)`;
  };

  /** Отмена жеста при системном прерывании (`pointercancel` / `touchcancel`). */
  const cancelDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.active) snapBack();
  };

  /** Завершение свайпа: скрытие клавиатуры, закрытие по безопасной политике или мягкий возврат. */
  const endDrag = (timeStamp: number) => {
    const drag = dragRef.current;
    dragRef.current = null;
    const el = contentRef.current;
    if (!drag?.active || !el) return;
    const dt = Math.max(1, timeStamp - drag.time);
    const velocity = drag.dy / dt;
    const action = resolveSheetSwipeAction({
      sheet: el,
      dy: drag.dy,
      velocity,
      lastStepDy: drag.lastStepDy,
    });
    if (action === 'dismiss-keyboard') {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      snapBack();
      return;
    }
    if (action !== 'close') {
      snapBack();
      return;
    }
    el.style.transition = `transform 190ms ${SHEET_EASE}`;
    el.style.transform = 'translate3d(0, 100%, 0)';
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
        ref={contentRef}
        side="bottom"
        showCloseButton={false}
        overlay={overlay}
        overlayClassName="bg-foreground/25 dark:bg-black/55"
        data-swiped={swiped ? '' : undefined}
        onTouchStart={(event) => {
          const touch = event.touches[0];
          if (!touch || event.touches.length !== 1) {
            cancelDrag();
            return;
          }
          beginDrag(touch.clientY, event.timeStamp, event.target, null);
        }}
        onTouchMove={(event) => {
          if (!dragRef.current) return;
          if (event.touches.length !== 1) {
            cancelDrag();
            return;
          }
          updateDrag(event.touches[0]!.clientY, event.timeStamp);
        }}
        onTouchEnd={(event) => endDrag(event.timeStamp)}
        onTouchCancel={cancelDrag}
        onPointerDown={(event) => {
          // На сенсорных экранах ведёт touch-пайплайн без блокировки скролла; мышь/стилус — через pointer.
          if (event.pointerType === 'touch') return;
          const fromHandle =
            event.target instanceof Element &&
            Boolean(event.target.closest('[data-sheet-drag-zone]'));
          beginDrag(event.clientY, event.timeStamp, event.target, event.pointerId, fromHandle);
        }}
        onPointerMove={(event) => {
          if (event.pointerType === 'touch' || dragRef.current?.pointerId !== event.pointerId) {
            return;
          }
          updateDrag(event.clientY, event.timeStamp);
        }}
        onPointerUp={(event) => {
          if (event.pointerType === 'touch' || dragRef.current?.pointerId !== event.pointerId) {
            return;
          }
          endDrag(event.timeStamp);
        }}
        onPointerCancel={(event) => {
          if (event.pointerType === 'touch') return;
          cancelDrag();
        }}
        className={cn(
          'flex max-h-[min(92dvh,calc(100dvh-max(env(safe-area-inset-top,0px),16px)))] flex-col gap-0 overflow-hidden rounded-t-2xl border-t border-border bg-popover p-0 text-popover-foreground overscroll-contain',
          !footer && 'pb-[max(env(safe-area-inset-bottom,0px),16px)]',
          className,
        )}
      >
        {/* Верхняя ручка-индикатор свайпа вниз */}
        <div
          data-sheet-drag-zone=""
          className="flex shrink-0 touch-none items-center justify-center pt-2.5 pb-1"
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

        {/* Чистая шапка шторки без крестика X: закрытие свайпом вниз в любом месте или «Назад» */}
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
