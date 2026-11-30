import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/**
 * Ширина пилюли таймера (#1049, финальная схема 30.11): окно фиксированной
 * ширины стоит на месте, Rust обрезает его регионом по пилюле. Раскрытие и
 * сужение — CSS-переход ширины ПИЛЮЛИ внутри неподвижного окна (канон
 * node-rail: 300 мс, cubic-bezier(0.4,0,0.2,1)) — WebView2 нечего догонять,
 * ни мерцания, ни отрыва края (Tauri #13270/#15569).
 *
 * Регион: раскрытие — сразу финальный (лишняя площадь прозрачна), сужение —
 * после transitionend (пилюля не обрезается посреди анимации).
 *
 * Ширина = сумма естественных ширин трёх групп (все shrink-0): замер не
 * зависит от текущей ширины пилюли и не врёт посреди перехода.
 */
export function usePlateWidth({
  active,
  expanded,
  measureKey,
  groups,
  report,
}: {
  /** Есть данные таймера — пилюля отрисована. */
  active: boolean;
  expanded: boolean;
  /** Меняется вместе с текстом пилюли (время, секунды) — повод перемерить. */
  measureKey: string;
  groups: {
    left: RefObject<HTMLDivElement | null>;
    middle: RefObject<HTMLDivElement | null>;
    right: RefObject<HTMLDivElement | null>;
  };
  /** Сообщить Rust ширину региона (логические px). */
  report: (width: number) => void;
}) {
  const [width, setWidth] = useState(0);
  /** Переходы включаются, когда первый показ устоялся (антимерцание старта). */
  const [animate, setAnimate] = useState(false);
  const [fontsTick, setFontsTick] = useState(0);
  const widthNow = useRef(0);
  const shrinkTarget = useRef<number | null>(null);
  const shrinkTimer = useRef(0);

  const finishShrink = useCallback(() => {
    window.clearTimeout(shrinkTimer.current);
    const target = shrinkTarget.current;
    if (target === null) return;
    shrinkTarget.current = null;
    // Срез региона — через два кадра: WebView2 сначала показывает финальную
    // узкую пилюлю, иначе регион режет ещё не перерисованный кадр. Новое
    // раскрытие за это время отменяет срез (ширина уже другая).
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (widthNow.current === target && shrinkTarget.current === null) report(target);
      }),
    );
  }, [report]);

  useLayoutEffect(() => {
    if (!active) return;
    const { left, middle, right } = groups;
    if (!left.current || !middle.current || !right.current) return;
    const target = Math.ceil(
      left.current.getBoundingClientRect().width +
        (expanded ? middle.current.getBoundingClientRect().width : 0) +
        right.current.getBoundingClientRect().width,
    );
    const from = widthNow.current;
    if (target === from) return;
    widthNow.current = target;
    setWidth(target);
    window.clearTimeout(shrinkTimer.current);
    if (!animate || target > from) {
      shrinkTarget.current = null;
      report(target);
      return;
    }
    shrinkTarget.current = target;
    // Страховка: transitionend не приходит у прерванного перехода.
    shrinkTimer.current = window.setTimeout(finishShrink, 400);
  }, [active, expanded, measureKey, fontsTick, animate, groups, report, finishShrink]);

  useEffect(() => {
    if (!active || animate) return;
    void document.fonts?.ready.then(
      () => setFontsTick((n) => n + 1),
      () => undefined,
    );
    const timer = window.setTimeout(() => setAnimate(true), 600);
    return () => window.clearTimeout(timer);
  }, [active, animate]);

  useEffect(() => () => window.clearTimeout(shrinkTimer.current), []);

  const onTransitionEnd = useCallback(
    (event: React.TransitionEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget && event.propertyName === 'width') finishShrink();
    },
    [finishShrink],
  );

  return { width, animate, onTransitionEnd };
}
