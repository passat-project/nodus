import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { invoke } from '@tauri-apps/api/core';

/** Дождаться n кадров отрисовки. */
function frames(n: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) =>
      left === 0 ? resolve() : requestAnimationFrame(() => step(left - 1));
    step(n);
  });
}

/**
 * Ширина пилюли таймера (#1049, финальная схема 30.11): окно фиксированной
 * ширины стоит на месте и вне пилюли прозрачно для кликов (Rust). Раскрытие
 * и сужение — CSS-переход ширины ПИЛЮЛИ внутри неподвижного окна (канон
 * node-rail: 300 мс, cubic-bezier(0.4,0,0.2,1)) — WebView2 нечего догонять,
 * ни мерцания, ни отрыва края (Tauri #13270/#15569).
 *
 * Появление: окно показывается с пилюлей нулевой ширины, затем она плавно
 * выезжает из якорного края до своего размера (вердикт 30.11 — не «резко
 * появляется»).
 *
 * Ширина = сумма естественных ширин трёх групп (все shrink-0): замер не
 * зависит от текущей ширины пилюли и не врёт посреди перехода. Rust узнаёт
 * ширину как зону попаданий мыши: раскрытие — сразу, сужение — после
 * transitionend (пилюля кликабельна, пока видна).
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
  /** Сообщить Rust ширину пилюли (логические px). */
  report: (width: number) => Promise<unknown>;
}) {
  const [width, setWidth] = useState(0);
  /** Переходы включены — с началом выезда при появлении. */
  const [animate, setAnimate] = useState(false);
  const [fontsTick, setFontsTick] = useState(0);
  const widthNow = useRef(0);
  /** Выезд при появлении начался — дальше ширина применяется сразу. */
  const entered = useRef(false);
  const shrinkTarget = useRef<number | null>(null);
  const shrinkTimer = useRef(0);

  const finishShrink = useCallback(() => {
    window.clearTimeout(shrinkTimer.current);
    const target = shrinkTarget.current;
    if (target === null) return;
    shrinkTarget.current = null;
    void report(target);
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
    if (!entered.current) {
      // До выезда пилюля нулевой ширины: окно показывается пустым, затем
      // пилюля выезжает до актуальной (уже догнавшей шрифты) ширины.
      if (from !== 0) {
        void report(target);
        return;
      }
      entered.current = true;
      void report(target)
        .then(() => frames(2))
        .then(() => invoke('popup_ready'))
        .catch(() => undefined)
        .then(() => frames(2))
        .then(() => {
          setAnimate(true);
          setWidth(widthNow.current);
        });
      return;
    }
    if (!animate) {
      void report(target);
      return;
    }
    setWidth(target);
    window.clearTimeout(shrinkTimer.current);
    if (target > from) {
      shrinkTarget.current = null;
      void report(target);
      return;
    }
    shrinkTarget.current = target;
    // Страховка: transitionend не приходит у прерванного перехода.
    shrinkTimer.current = window.setTimeout(finishShrink, 400);
  }, [active, expanded, measureKey, fontsTick, animate, groups, report, finishShrink]);

  // Догрузка шрифтов меняет ширину текста — перемерить.
  useEffect(() => {
    if (!active) return;
    void document.fonts?.ready.then(
      () => setFontsTick((n) => n + 1),
      () => undefined,
    );
  }, [active]);

  useEffect(() => () => window.clearTimeout(shrinkTimer.current), []);

  const onTransitionEnd = useCallback(
    (event: React.TransitionEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget && event.propertyName === 'width') finishShrink();
    },
    [finishShrink],
  );

  return { width, animate, onTransitionEnd };
}
