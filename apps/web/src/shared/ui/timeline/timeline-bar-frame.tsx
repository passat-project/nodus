import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

import type { DragEdge } from './drag-math.js';
import { BAR_HEIGHT, barTop } from './timeline-geometry.js';

/** Стили ручек изменения границ полосы слева и справа. */
const HANDLE_CLASS =
  'absolute inset-y-0 w-1.5 cursor-ew-resize opacity-0 transition-opacity group-hover/bar:opacity-100 group-focus-visible/bar:opacity-100 bg-current/30';

/**
 * Базовая оболочка полосы таймлайна (#1097, #470):
 * позиционирование по процентам и дорожке, шевроны обрезанного края,
 * затухающий правый край для открытых периодов (`openEnded`), ручки растяжения
 * и перемещение стрелками клавиатуры.
 */
export function TimelineBarFrame({
  leftPct,
  widthPct,
  lane,
  topPx,
  heightPx,
  clippedStart,
  clippedEnd,
  openEnded,
  dragging = false,
  canDragStart = true,
  canDragEnd = true,
  ariaLabel,
  title,
  dataAttr,
  className,
  style,
  onClick,
  onDragStart,
  onNudge,
  children,
}: {
  leftPct: number;
  widthPct: number;
  lane: number;
  /** Явное вертикальное смещение полосы в px (для высоких двухстрочных полос ресурсов). */
  topPx?: number;
  /** Явная высота полосы в px (по умолчанию однострочная `BAR_HEIGHT`). */
  heightPx?: number;
  clippedStart: boolean;
  clippedEnd: boolean;
  openEnded: boolean;
  dragging?: boolean;
  canDragStart?: boolean;
  canDragEnd?: boolean;
  ariaLabel: string;
  title?: string;
  dataAttr?: Record<string, string>;
  className?: string;
  style?: CSSProperties;
  onClick: () => void;
  onDragStart?: (edge: DragEdge, event: PointerEvent<HTMLElement>) => void;
  onNudge?: (edge: DragEdge, delta: -1 | 1) => void;
  children: ReactNode;
}) {
  const draggable = Boolean(onDragStart);

  /** Сдвиг полосы или её правого края клавишами ArrowLeft / ArrowRight. */
  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!onNudge || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    if (event.shiftKey && (clippedEnd || openEnded)) return;
    event.preventDefault();
    onNudge(event.shiftKey ? 'end' : 'move', event.key === 'ArrowLeft' ? -1 : 1);
  }

  return (
    <button
      type="button"
      {...dataAttr}
      onClick={onClick}
      onKeyDown={handleKeyDown}
      onPointerDown={draggable ? (event) => onDragStart?.('move', event) : undefined}
      aria-label={ariaLabel}
      aria-keyshortcuts={
        onNudge ? 'ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight' : undefined
      }
      title={title}
      style={{
        left: `${leftPct}%`,
        width: `${widthPct}%`,
        top: topPx ?? barTop(lane),
        height: heightPx ?? BAR_HEIGHT,
        ...(openEnded && !clippedEnd
          ? {
              maskImage: 'linear-gradient(to right, #000 calc(100% - min(14px, 40%)), transparent)',
            }
          : {}),
        ...style,
      }}
      className={cn(
        'group/bar @container absolute min-w-1 overflow-hidden border text-left text-xs transition-colors select-none',
        'focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none',
        clippedStart ? 'rounded-l-none border-l-0' : 'rounded-l-md',
        clippedEnd || openEnded ? 'rounded-r-none border-r-0' : 'rounded-r-md',
        draggable && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        dragging && 'z-10 border-ring',
        className,
      )}
    >
      {clippedStart ? (
        <ChevronLeft
          aria-hidden
          className="absolute top-1/2 left-0.5 size-3 -translate-y-1/2 opacity-70 @max-[1.75rem]:hidden"
          strokeWidth={2}
        />
      ) : null}
      {children}
      {clippedEnd && !openEnded ? (
        <ChevronRight
          aria-hidden
          className="absolute top-1/2 right-0.5 size-3 -translate-y-1/2 opacity-70 @max-[1.75rem]:hidden"
          strokeWidth={2}
        />
      ) : null}
      {draggable && canDragStart && !clippedStart ? (
        <span
          aria-hidden
          className={cn(HANDLE_CLASS, 'left-0')}
          onPointerDown={(event) => {
            event.stopPropagation();
            onDragStart?.('start', event);
          }}
        />
      ) : null}
      {draggable && canDragEnd && !clippedEnd && !openEnded ? (
        <span
          aria-hidden
          className={cn(HANDLE_CLASS, 'right-0')}
          onPointerDown={(event) => {
            event.stopPropagation();
            onDragStart?.('end', event);
          }}
        />
      ) : null}
    </button>
  );
}
