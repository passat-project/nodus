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
  const [element, setElement] = useState<HTMLElement | null>(null);

  // Узел может появиться позже первого маунта (скелетон): следим за ref на
  // каждом коммите и перезапускаем наблюдение на смену узла (как useElementWidth).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- ref появляется позже маунта
  useLayoutEffect(() => {
    const next = ref.current;
    if (next !== element) setElement(next);
  });

  useLayoutEffect(() => {
    if (!element) return;
    const measure = (layoutWidth?: number) => {
      const next = fitsRef.current(layoutWidth ?? element.offsetWidth);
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
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return result;
}
