import type { PointerEvent, ReactNode, RefObject } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { DRAWER_WIDTH_TRANSITION } from '../panel/drawer-motion.js';

/**
 * Левая выдвижная колонка навигатора ветки/связей карточки сущности (#1266).
 *
 * Обёртка монтирована постоянно (`0 ↔ width`), чтобы первое открытие после
 * перезагрузки шло плавно; во время перетаскивания перегородки (`dragging`)
 * transition снимается и внутренний блок следует за шириной 1:1, а во время
 * анимации держит целевую ширину, чтобы дерево не «плющилось».
 */
export function CardBranchSlot({
  branchRef,
  open,
  width,
  dragging,
  mounted,
  animate = true,
  children,
}: {
  branchRef: RefObject<HTMLDivElement | null>;
  open: boolean;
  width: number;
  dragging: boolean;
  mounted: boolean;
  /** Включать ли transition ширины: во время FLIP-раскрытия карточки выключен,
   *  чтобы внутренние переходы не ломали композиторную анимацию слайдера. */
  animate?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={branchRef}
      aria-hidden={!open}
      inert={!open}
      className={cn(
        'min-h-0 shrink-0 overflow-hidden',
        !dragging && animate && DRAWER_WIDTH_TRANSITION,
      )}
      style={{ width: open ? width : 0 }}
    >
      <div className="h-full" style={{ width: dragging ? '100%' : width }}>
        {mounted ? children : null}
      </div>
    </div>
  );
}

/** Перегородка ресайза левой колонки навигатора (задача / письмо).
 *  Хит-зона — первые 12px ПАНЕЛИ ДАННЫХ (справа от границы), не поверх
 *  скроллбара навигатора (#1366). */
export function CardBranchSplitter({
  onPointerDown,
  onDoubleClick,
}: {
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      role="separator"
      aria-orientation="vertical"
      aria-label={ui.common.resizePanel}
      title={ui.common.resizePanel}
      className="group absolute top-0 left-0 z-20 h-full w-3 cursor-col-resize"
    >
      <span className="absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-port/60 opacity-0 transition-opacity group-hover:opacity-100" />
    </div>
  );
}
