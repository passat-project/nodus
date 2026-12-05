import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Плавный контейнер высоты для drill-down поповеров (best practice `nodus-ui-style`, #1259):
 * на первом кадре фиксирует начальную высоту без рывка, а при смене шага (`viewKey`)
 * мягко анимирует только `height` (200 мс) с деликатным `fade-in` содержимого —
 * без лишних горизонтальных сдвигов текста.
 */
export function AnimatedPopoverBody({
  viewKey,
  children,
}: {
  viewKey: string;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const [animate, setAnimate] = useState(false);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.ceil(el.getBoundingClientRect().height);
      if (next > 0) setHeight(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewKey]);

  // Включаем transition только после первого измерения, чтобы открытие не стартовало с 0px.
  useEffect(() => {
    if (height === undefined || animate) return;
    const id = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(id);
  }, [height, animate]);

  return (
    <div
      style={height !== undefined ? { height } : undefined}
      className={cn('overflow-hidden', animate && 'transition-[height] duration-200 ease-out')}
    >
      <div
        ref={innerRef}
        key={viewKey}
        className={cn(animate && 'animate-in duration-150 fade-in-0')}
      >
        {children}
      </div>
    </div>
  );
}
