import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { useWindowPointerDrag } from '../use-window-pointer-drag.js';

/**
 * Перегородка между двумя областями вкладок (#746): тянется мышью/пальцем,
 * фокусируется с клавиатуры (стрелки 8 px, Shift 24, Home/End — к минимуму/
 * максимуму), двойной клик/Enter — 50/50. Роль `separator` с aria-valuenow.
 * Перегородка — оверлей поверх границы: трек не съедает ширину, поэтому
 * пороги solver'а не зависят от неё.
 */
export function CardTabSplitter({
  leftW,
  totalW,
  minLeft,
  minRight,
  onChange,
  onCommit,
  onReset,
  className,
}: {
  leftW: number;
  totalW: number;
  minLeft: number;
  minRight: number;
  /** Отрисовка во время тяги/клавиатуры (px левой области). */
  onChange: (leftW: number) => void;
  /** Коммит предпочтения: pointerup / шаг клавиатуры. */
  onCommit: (leftW: number) => void;
  /** Двойной клик/Enter — сброс 50/50. */
  onReset: () => void;
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const startRef = useRef({ x: 0, w: leftW });
  const drag = useWindowPointerDrag();
  const maxLeft = Math.max(minLeft, totalW - minRight);
  const clamp = useCallback(
    (value: number) => Math.min(Math.max(value, minLeft), maxLeft),
    [minLeft, maxLeft],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    startRef.current = { x: event.clientX, w: leftW };
    setDragging(true);
    drag({
      onMove: (move) => {
        onChange(clamp(startRef.current.w + (move.clientX - startRef.current.x)));
      },
      onEnd: (up) => {
        setDragging(false);
        onCommit(clamp(startRef.current.w + (up.clientX - startRef.current.x)));
      },
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 24 : 8;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onChange(clamp(leftW - step));
      onCommit(clamp(leftW - step));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onChange(clamp(leftW + step));
      onCommit(clamp(leftW + step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onChange(minLeft);
      onCommit(minLeft);
    } else if (event.key === 'End') {
      event.preventDefault();
      onChange(maxLeft);
      onCommit(maxLeft);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ui.cardTabs.resize}
      title={ui.cardTabs.resize}
      aria-valuenow={Math.round(leftW)}
      aria-valuemin={minLeft}
      aria-valuemax={Math.round(maxLeft)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className={cn(
        // Фокус — не бокс-рамка на всю высоту (две вертикальные линии читались
        // «лестницей»), а подсвеченная полоса ручки + линия в цвет действия.
        // Хит-зона — первые 12px ПРАВОЙ области, не поверх скроллбара левой
        // (#1366).
        'group absolute inset-y-0 z-20 w-3 cursor-col-resize touch-none outline-none focus-visible:bg-primary/10',
        className,
      )}
      style={{ left: leftW }}
    >
      <span
        className={cn(
          'absolute inset-y-0 left-0 -translate-x-1/2 bg-border transition-[background-color,width]',
          dragging
            ? 'w-0.5 bg-port'
            : 'w-px group-hover:bg-port/60 group-focus-visible:w-0.5 group-focus-visible:bg-primary',
        )}
      />
    </div>
  );
}
