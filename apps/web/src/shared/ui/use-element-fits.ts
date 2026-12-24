import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Булев порог ширины элемента через ResizeObserver: состояние меняется только
 * при смене результата предиката, а не на каждый пиксель ресайза. Тяжёлые
 * хосты не перерисовываются покадрово при перетаскивании перегородок/окна.
 * Возвращает `null`, пока элемент не измерен.
 */
export function useElementFits(
  ref: RefObject<HTMLElement | null>,
  fits: (width: number) => boolean,
): boolean | null {
  const fitsRef = useRef(fits);
  fitsRef.current = fits;
  const resultRef = useRef<boolean | null>(null);
  const [result, setResult] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (layoutWidth?: number) => {
      const next = fitsRef.current(layoutWidth ?? el.offsetWidth);
      if (resultRef.current === next) return;
      resultRef.current = next;
      setResult(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      measure(box?.inlineSize);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return result;
}
