import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Ширина элемента через ResizeObserver (для solver'а карточки).
 *
 * Элемент может появиться ПОЗЖЕ первого маунта (карточка сначала рендерит
 * скелетон, данные приходят асинхронно): `ref.current` в первом layout-эффекте
 * ещё null. Поэтому наблюдаемый элемент — состояние, которое обновляется на
 * каждом коммите, если ref уже указывает на новый DOM-узел; наблюдение
 * перезапускается на смену узла.
 *
 * Ширина — LAYOUT-размер (`offsetWidth`/`borderBoxSize`), не
 * `getBoundingClientRect`: карточка открывается FLIP-анимацией раскрытия из
 * строки списка (transform scale), и rect в этот момент возвращает
 * масштабированную ширину. ResizeObserver на transform не срабатывает —
 * измерение навсегда оставалось «узким», справа от полосы вкладок чернел
 * зазор до края карточки (фидбек владельца 11.11).
 */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const lastRef = useRef(-1);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- узел появляется позже маунта (скелетон): детектор обязан бежать на каждом коммите
  useLayoutEffect(() => {
    const next = ref.current;
    if (next !== element) {
      setElement(next);
      // Измеряем layout-ширину СИНХРОННО в том же layout-эффекте, чтобы не
      // плодить лишний промежуточный коммит с `width = 0` до paint браузера.
      if (next) {
        const measured = Math.round(next.offsetWidth);
        if (measured !== lastRef.current) {
          lastRef.current = measured;
          setWidth(measured);
        }
      }
    }
  });

  useLayoutEffect(() => {
    if (!element) return;
    const measure = (layoutWidth?: number) => {
      const next = Math.round(layoutWidth ?? element.offsetWidth);
      if (next !== lastRef.current) {
        lastRef.current = next;
        setWidth(next);
      }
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

  return width;
}

/**
 * Реактивно сообщает, уже ли ширина DOM-контейнера порога `maxWidthPx` (#1869, #1870).
 *
 * Построен по тому же жизненному циклу, что `useElementWidth` (`useLayoutEffect`
 * + отслеживание узла, появившегося позже маунта): на узких экранах переключение
 * происходит до первого кадра без мигания десктопной раскладки. В jsdom/SSR
 * (ширина 0) и без `ResizeObserver` остаётся `false` — десктопная раскладка
 * по умолчанию не ломается.
 *
 * В state живёт ТОЛЬКО булев результат сравнения: пока ширина меняется в одной
 * стороне порога (анимация ширины реек шелла, ресайз окна), компонент-потребитель
 * не перерисовывается. Живая числовая ширина в state перерисовывала тяжёлое
 * поддерево каждый кадр анимации рейки — канбан «Задач» дёргался (#1957).
 */
export function useElementWidthBelow<T extends HTMLElement>(
  maxWidthPx: number,
): { ref: RefObject<T | null>; below: boolean } {
  const ref = useRef<T | null>(null);
  const [below, setBelow] = useState(false);
  const [element, setElement] = useState<T | null>(null);
  const belowRef = useRef(false);

  const applyWidth = useCallback(
    (width: number) => {
      const next = width > 0 && width < maxWidthPx;
      if (next === belowRef.current) return;
      belowRef.current = next;
      setBelow(next);
    },
    [maxWidthPx],
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps -- узел появляется позже маунта (скелетон): детектор обязан бежать на каждом коммите
  useLayoutEffect(() => {
    const next = ref.current;
    if (next === element) return;
    setElement(next);
    // Измеряем синхронно в том же layout-эффекте, чтобы не плодить
    // промежуточный коммит с ложным порогом до paint браузера.
    if (next) applyWidth(Math.round(next.offsetWidth));
  });

  useLayoutEffect(() => {
    if (!element) return;
    applyWidth(Math.round(element.offsetWidth));
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      applyWidth(Math.round(box?.inlineSize ?? element.offsetWidth));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, applyWidth]);

  return { ref, below };
}
