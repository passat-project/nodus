import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import {
  inlineFieldsMinWidth,
  measureActionBarWidth,
  measureCompactBarMinWidth,
  measurePrimaryActionMinWidth,
} from './action-bar-measure.js';
import { actionBarSignature } from './action-bar-signature.js';
import { CARD_TAB_WIDTH } from './card-tabs-width.js';

export {
  inlineFieldsMinWidth,
  measureActionBarWidth,
  measureCompactBarMinWidth,
  measurePrimaryActionMinWidth,
};

/**
 * Реактивно отслеживает требуемую ширину левой панели под все кнопки нижнего бара
 * и компактный режим (#1539, #2067). Возвращает callback `ref` (корректно срабатывает
 * даже после скелетона, когда DOM-узел появляется не на первом рендере), `requiredWidth`
 * (полная ширина с подписями), `compactWidth` (текущая ширина в compact),
 * `compactMinWidth` (инвариантный минимум бара в compact) и `primaryMinWidth`.
 *
 * `paused` (drag перегородки): замеры `requiredWidth`/`primaryMinWidth`/`compactMinWidth`
 * замораживаются до `pointerup`, чтобы ререндер не перезаписал императивный `style.width`
 * под курсором, но сам `compact` переключается живьём относительно измеренного порога.
 */
export function useActionBarWidth(
  enabled: boolean,
  { paused = false }: { paused?: boolean } = {},
): {
  ref: (node: HTMLElement | null) => void;
  requiredWidth: number | undefined;
  primaryMinWidth: number | undefined;
  compactMinWidth: number | undefined;
  compactWidth: number | undefined;
  compact: boolean;
} {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [requiredWidth, setRequiredWidth] = useState<number | undefined>(undefined);
  const [primaryMinWidth, setPrimaryMinWidth] = useState<number | undefined>(undefined);
  const [compactMinWidth, setCompactMinWidth] = useState<number | undefined>(undefined);
  const [compactWidth, setCompactWidth] = useState<number | undefined>(undefined);
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(false);
  const requiredRef = useRef<number | undefined>(undefined);
  const fullSignatureRef = useRef<string | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const updateRef = useRef<() => void>(() => undefined);
  const prevCompactRef = useRef(compact);
  const prevPausedRef = useRef(paused);

  const applyCompact = useCallback((next: boolean) => {
    if (compactRef.current === next) return;
    compactRef.current = next;
    setCompact(next);
  }, []);

  const ref = useCallback((node: HTMLElement | null) => {
    setEl(node);
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !el) {
      updateRef.current = () => undefined;
      requiredRef.current = undefined;
      fullSignatureRef.current = null;
      compactRef.current = false;
      setRequiredWidth(undefined);
      setPrimaryMinWidth(undefined);
      setCompactMinWidth(undefined);
      setCompactWidth(undefined);
      setCompact(false);
      return;
    }

    /** Пересчитывает ширины и обновляет состояние только при изменении. */
    const update = () => {
      const available = el.clientWidth || el.getBoundingClientRect().width;
      if (pausedRef.current) {
        // Во время drag держим ширины/пол стабильными, но мгновенно сворачиваем
        // и разворачиваем иконки прямо под курсором без ожидания pointerup (#2067).
        const threshold = requiredRef.current;
        if (!threshold || available <= 0) return;
        if (!compactRef.current && threshold > available + 1) {
          applyCompact(true);
        } else if (compactRef.current && available >= threshold) {
          applyCompact(false);
        }
        return;
      }

      const rawPrimary = measurePrimaryActionMinWidth(el);
      const nextPrimary = rawPrimary > 0 ? rawPrimary : undefined;
      setPrimaryMinWidth((prev) => (prev === nextPrimary ? prev : nextPrimary));

      const rawCompactMin = measureCompactBarMinWidth(el);
      const nextCompactMin = rawCompactMin > 0 ? rawCompactMin : undefined;
      setCompactMinWidth((prev) => (prev === nextCompactMin ? prev : nextCompactMin));

      const measured = measureActionBarWidth(el);
      const normalized = measured > 0 ? measured : undefined;
      const sig = actionBarSignature(el);

      if (!compactRef.current) {
        const sameSignature = fullSignatureRef.current === sig;
        fullSignatureRef.current = sig;
        const isOverflowingNow = Boolean(normalized && available > 0 && normalized > available + 1);
        // Не перезаписываем уже известный точный порог замером на пережатой кнопке,
        // чтобы при обратном расширении кнопка не застревала в компактном виде (#2067).
        if (!isOverflowingNow || !sameSignature || !requiredRef.current) {
          requiredRef.current = normalized;
          setRequiredWidth((prev) => (prev === normalized ? prev : normalized));
        }
        const threshold = requiredRef.current ?? normalized;
        if (threshold && available > 0 && threshold > available + 1) {
          applyCompact(true);
        }
        return;
      }

      setCompactWidth((prev) => (prev === normalized ? prev : normalized));
      if (sig !== fullSignatureRef.current) {
        // Кнопки/подписи сменились в compact: показываем полный бар на один
        // рендер и заново измеряем порог выхода из compact.
        applyCompact(false);
        return;
      }
      if (!requiredRef.current || (available > 0 && available >= requiredRef.current)) {
        applyCompact(false);
      }
    };

    updateRef.current = update;
    update();

    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    resizeObserver?.observe(el);
    if (el.firstElementChild) resizeObserver?.observe(el.firstElementChild);

    // Отслеживаем появление/исчезновение кнопок (например, после загрузки
    // переходов маршрута или переключения состояния таймера).
    const mutationObserver =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(update) : null;
    mutationObserver?.observe(el, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'style'],
    });

    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      updateRef.current = () => undefined;
    };
  }, [el, enabled, applyCompact]);

  // Пересчёт после смены compact/paused: DOM бара уже обновлён, а observer'ы
  // не пересоздаются на каждый замер (derived from refs).
  useLayoutEffect(() => {
    if (prevCompactRef.current === compact && prevPausedRef.current === paused) return;
    prevCompactRef.current = compact;
    prevPausedRef.current = paused;
    updateRef.current();
  }, [compact, paused]);

  return { ref, requiredWidth, primaryMinWidth, compactMinWidth, compactWidth, compact };
}

/**
 * Вычисляет `dataPref`, `dataMin` для `solveCardWidths` и `minWidth` для
 * ручного ресайза (#1539, #2067):
 * - пол (`floor`): максимум из `CARD_TAB_WIDTH.dataMin`, `primaryMinWidth` и
 *   `compactMinWidth` — панель нельзя сузить так, чтобы таймер или вторичная
 *   кнопка-иконка со стрелкой налезли друг на друга;
 * - в авто-режиме (`userWidth === undefined`) учитывает `minAutoWidth` (для
 *   однострочного отображения полей «название слева — значение справа») и
 *   `requiredActionW`, но не забирает у чата его минимум `CARD_TAB_WIDTH.chatMin`;
 * - ручное предпочтение `userWidth` сохраняется, но не ниже пола.
 */
export function resolveAutoDataWidths({
  requiredActionW,
  primaryMinWidth,
  compactMinWidth,
  minAutoWidth,
  rowWidth,
  userWidth,
}: {
  requiredActionW: number | undefined;
  primaryMinWidth?: number | undefined;
  compactMinWidth?: number | undefined;
  minAutoWidth?: number | undefined;
  rowWidth: number;
  userWidth: number | undefined;
}): { dataPref: number; dataMin: number; minWidth: number } {
  const floor = Math.max(CARD_TAB_WIDTH.dataMin, primaryMinWidth ?? 0, compactMinWidth ?? 0);
  if (userWidth !== undefined) {
    return { dataPref: Math.max(floor, userWidth), dataMin: floor, minWidth: floor };
  }
  const baseAutoW = Math.max(CARD_TAB_WIDTH.dataPref, minAutoWidth ?? 0, floor);
  const autoDataW = requiredActionW ? Math.max(baseAutoW, requiredActionW) : baseAutoW;
  const dataMin =
    rowWidth > 0
      ? Math.min(autoDataW, Math.max(floor, rowWidth - CARD_TAB_WIDTH.chatMin))
      : autoDataW;
  return { dataPref: autoDataW, dataMin, minWidth: floor };
}

/**
 * Единая связка для левой панели карточки (#1539, #2067): измерение бара, компактный
 * режим и расчёт `dataPref`/`dataMin`/`minWidth` с защитой компактных иконок и
 * опциональной базовой шириной под однострочные поля (`inlineFieldsGutter`).
 */
export function useCardActionBarWidth({
  enabled,
  rowWidth,
  userWidth,
  paused = false,
  inlineFieldsGutter,
}: {
  enabled: boolean;
  rowWidth: number;
  userWidth: number | undefined;
  paused?: boolean;
  /** Задаёт базовую авто-ширину под однострочные поля `FieldRow` (true — с отступом `pl-16` под ветку). */
  inlineFieldsGutter?: boolean;
}) {
  const { ref, requiredWidth, primaryMinWidth, compactMinWidth, compact } = useActionBarWidth(
    enabled,
    { paused },
  );
  const minAutoWidth =
    inlineFieldsGutter !== undefined ? inlineFieldsMinWidth(inlineFieldsGutter) : undefined;
  const { dataPref, dataMin, minWidth } = resolveAutoDataWidths({
    requiredActionW: requiredWidth,
    primaryMinWidth,
    compactMinWidth,
    minAutoWidth,
    rowWidth,
    userWidth,
  });
  return { actionBarRef: ref, requiredWidth, dataPref, dataMin, minWidth, compact };
}
