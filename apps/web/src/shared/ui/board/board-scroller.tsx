import { useRef, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { ui } from '@nodus/contracts';

import { cn } from '@nodus/ui/lib/utils';

import { EDGE_ZONE_PX, type EdgeSide } from '../../lib/board/edge-scroll.js';
import { BOARD_ROW_CLASS } from './board-metrics.js';
import { useBoardEdgeScroll, type EdgeHintPointerHandlers } from './use-board-edge-scroll.js';

/**
 * Горизонтальный скроллер канбан-доски — общий для всех досок (#366):
 * ряд колонок + навигация широкой доски (прокрутка подводом курсора к краю,
 * `Shift + колесо мыши`, клик по стрелке края, drag-to-pan фона — `use-board-edge-scroll`).
 * Зоны края — индикаторы поверх доски БЕЗ перехвата указателя: клики и меню
 * крайних колонок проходят насквозь, кликабельна только сама круглая кнопка-стрелка.
 * className — отступы конкретной доски (их же зеркалит KanbanSkeleton). Геометрия
 * ряда (зазор, внешние отступы) — из `board-metrics.ts` (#730): узкие колонки и
 * 6+ колонок на Full HD.
 */
export function BoardScroller({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { panning, handlers, hintProps } = useBoardEdgeScroll(ref, {
    trackViewportWidth: false,
  });

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={ref}
        data-board-scroller=""
        className={cn(BOARD_ROW_CLASS, 'select-none', panning && 'cursor-grabbing', className)}
        {...handlers}
      >
        {children}
      </div>
      <EdgeHints {...hintProps} shadows={false} />
    </div>
  );
}

/** Индикаторы краёв широкой области (доски и таблицы журналов, #366, #1836):
 *  кладутся СОСЕДЯМИ скролл-контейнера в relative-обёртку — стоят на месте при
 *  вертикальной прокрутке.
 *  - Мягкая тень на краю (`shadows`) видна ВСЕГДА, когда в эту сторону есть
 *    скрытые колонки — мгновенный визуальный сигнал горизонтального скролла.
 *  - Круглая кнопка-стрелка появляется при `show` и кликабельна (`onScrollSide`),
 *    сама 48px-зона остаётся `pointer-events-none`, чтобы не мешать кликам в ячейки.
 *  - `insetLeft` — ширина закреплённой слева колонки: левая тень и стрелка
 *    встают правее неё (#1006). */
export function EdgeHints({
  room,
  hot,
  show = true,
  insetLeft = 0,
  onScrollSide,
  hintHandlers,
  shadows = true,
}: {
  room: { left: boolean; right: boolean };
  hot: EdgeSide | null;
  /** Таблицы: кнопки-стрелки всплывают при наведении на список; доска — всегда. */
  show?: boolean;
  /** Отступ левой стрелки и тени от левого края обёртки, px (закреплённая колонка). */
  insetLeft?: number;
  /** Клик по круглой стрелке плавно пролистывает область в эту сторону (#1836). */
  onScrollSide?: (side: EdgeSide) => void;
  /** Обработчики указателя для сохранения плавного hover-скролла при наведении прямо на кнопку-стрелку (#1883). */
  hintHandlers?: EdgeHintPointerHandlers;
  /** Показывать деликатную краевую тень переполнения даже в покое (таблицы). */
  shadows?: boolean;
}) {
  return (
    <>
      {shadows ? (
        <>
          <ScrollShadow side="left" visible={room.left} insetLeft={insetLeft} />
          <ScrollShadow side="right" visible={room.right} />
        </>
      ) : null}
      <EdgeHint
        side="left"
        visible={room.left && show}
        hot={hot === 'left'}
        insetLeft={insetLeft}
        onClick={onScrollSide ? () => onScrollSide('left') : undefined}
        hintHandlers={hintHandlers}
      />
      <EdgeHint
        side="right"
        visible={room.right && show}
        hot={hot === 'right'}
        onClick={onScrollSide ? () => onScrollSide('right') : undefined}
        hintHandlers={hintHandlers}
      />
    </>
  );
}

/** Мягкая тень-индикатор скрытых колонок за краем видимой области (#1836). */
function ScrollShadow({
  side,
  visible,
  insetLeft = 0,
}: {
  side: EdgeSide;
  visible: boolean;
  insetLeft?: number;
}) {
  return (
    <div
      aria-hidden
      data-scroll-shadow={side}
      style={side === 'left' && insetLeft > 0 ? { left: insetLeft } : undefined}
      className={cn(
        'pointer-events-none absolute inset-y-0 z-30 w-4 transition-opacity duration-150',
        side === 'left'
          ? 'left-0 bg-gradient-to-r from-foreground/[0.045] to-transparent dark:from-black/25'
          : 'right-0 bg-gradient-to-l from-foreground/[0.045] to-transparent dark:from-black/25',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    />
  );
}

function EdgeHint({
  side,
  visible,
  hot,
  insetLeft = 0,
  onClick,
  hintHandlers,
}: {
  side: EdgeSide;
  visible: boolean;
  hot: boolean;
  insetLeft?: number;
  onClick?: () => void;
  hintHandlers?: EdgeHintPointerHandlers;
}) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight;
  const label = side === 'left' ? ui.common.scrollLeft : ui.common.scrollRight;
  const badgeClass = cn(
    'flex size-8 items-center justify-center rounded-full border border-border bg-card transition-colors',
    hot ? 'border-input text-foreground' : 'text-muted-foreground',
    onClick &&
      visible &&
      'pointer-events-auto cursor-pointer hover:border-input hover:text-foreground',
  );
  return (
    <div
      aria-hidden={!onClick || !visible}
      data-edge-hint={side}
      style={{
        width: EDGE_ZONE_PX,
        ...(side === 'left' && insetLeft > 0 ? { left: insetLeft } : {}),
      }}
      className={cn(
        'pointer-events-none absolute inset-y-0 z-40 flex items-center justify-center rounded-lg transition-[opacity,background-color] duration-150',
        side === 'left' ? 'left-0' : 'right-0',
        visible ? 'opacity-100' : 'opacity-0',
        hot && 'bg-accent/25',
      )}
    >
      {onClick ? (
        <button
          type="button"
          tabIndex={visible ? 0 : -1}
          aria-label={label}
          onPointerEnter={hintHandlers?.onPointerEnter}
          onPointerMove={hintHandlers?.onPointerMove}
          onPointerLeave={hintHandlers?.onPointerLeave}
          onPointerDown={(e) => {
            if (hintHandlers) hintHandlers.onPointerDown(e);
            else e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className={badgeClass}
        >
          <Icon className="size-4" strokeWidth={1.75} />
        </button>
      ) : (
        <span className={badgeClass}>
          <Icon className="size-4" strokeWidth={1.75} />
        </span>
      )}
    </div>
  );
}
