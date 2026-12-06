import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';

/**
 * Плавный контейнер высоты для drill-down поповеров (best practice `nodus-ui-style`, #1259, #1264):
 * измеряет реальную высоту через `offsetHeight`/`scrollHeight` (устойчиво к `zoom-in-95`),
 * фиксирует стартовую высоту без рывка, а `fade-in` содержимого включает только после
 * реальной смены `viewKey`, чтобы при открытии поповер не проваливался в `opacity: 0`.
 */
export function AnimatedPopoverBody({
  viewKey,
  children,
}: {
  viewKey: string;
  children: ReactNode;
}) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  /** Признак реального переключения шага: повторный `fade-in` не нужен на первом открытии. */
  const [hasSwitched, setHasSwitched] = useState(false);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const [animate, setAnimate] = useState(false);

  // Синхронное отслеживание смены шага через state (канон React 19, без мутаций ref в рендере).
  if (prevViewKey !== viewKey) {
    setPrevViewKey(viewKey);
    if (!hasSwitched) setHasSwitched(true);
  }
  const shouldFadeContent = animate && hasSwitched;

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const measure = () => {
      // offsetHeight / scrollHeight не искажаются CSS-трансформом `zoom-in-95` на 1-м кадре.
      const next = Math.max(el.offsetHeight, Math.ceil(el.scrollHeight));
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
        className={cn(shouldFadeContent && 'animate-in duration-150 fade-in-0')}
      >
        {children}
      </div>
    </div>
  );
}
