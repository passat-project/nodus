import { useCallback, useRef, useState, type PointerEvent, type RefObject } from 'react';

/** Кламп ширины панели: не уже minW и не шире maxW (maxW уже minW — degenerate
 *  контейнер — остаётся minW). */
export function clampPaneWidth(width: number, minW: number, maxW: number): number {
  return Math.min(Math.max(width, minW), Math.max(maxW, minW));
}

/**
 * Ширина панели с перегородкой, тянущейся мышью, и памятью localStorage
 * (канон use-chat-width: drag ИМПЕРАТИВНЫЙ — el.style.width в rAF, React не
 * рендерит дерево во время тяги; коммит state + память на pointerup).
 * От use-chat-width отличается отсутствием shrink/floor панели «О задаче» и
 * собственным ключом памяти: окно треда и дерево папок помнят свою ширину
 * отдельно от колонки чата карточек.
 *
 * @param paneRef — панель, которой drag выставляет ширину напрямую;
 * @param maxW — живой верхний предел (сузился контейнер — сузился предел);
 * @param edge — с какой стороны панели стоит перегородка: `'left'` для правой
 *   выдвижной панели (влево — шире) или `'right'` для левой колонки (вправо — шире).
 */
export function usePaneWidth({
  storeKey,
  defaultW,
  minW,
  maxW,
  paneRef,
  edge = 'left',
}: {
  storeKey: string;
  defaultW: number;
  minW: number;
  maxW: number;
  paneRef: RefObject<HTMLDivElement | null>;
  edge?: 'left' | 'right';
}) {
  const [preferredW, setPreferredW] = useState(() => {
    const stored = Number(localStorage.getItem(storeKey));
    return Number.isFinite(stored) && stored >= minW ? stored : defaultW;
  });
  const [dragging, setDragging] = useState(false);
  // Память пользователя живёт в preferredW: временное сужение контейнера
  // клампит только ЭФФЕКТИВНУЮ ширину (возврат при расширении), а drag
  // стартует от неё же — скачка на первом пикселе и потери ширины нет.
  const effectiveW = clampPaneWidth(preferredW, minW, maxW);
  const widthRef = useRef(effectiveW);
  widthRef.current = effectiveW;
  const maxRef = useRef(maxW);
  maxRef.current = maxW;

  const onDividerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      const startX = event.clientX;
      const startW = widthRef.current;
      let latest = startW;
      let raf = 0;
      setDragging(true);
      const onMove = (ev: globalThis.PointerEvent) => {
        // Для правой панели перегородка слева (влево — шире), для левой — справа (вправо — шире).
        const delta = edge === 'right' ? ev.clientX - startX : startX - ev.clientX;
        latest = clampPaneWidth(startW + delta, minW, maxRef.current);
        // Не чаще одного кадра (pointermove идёт плотнее refresh rate).
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          const el = paneRef.current;
          if (el) el.style.width = `${latest}px`;
        });
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        if (raf) cancelAnimationFrame(raf);
        setDragging(false);
        setPreferredW(latest);
        localStorage.setItem(storeKey, String(latest));
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      // pointercancel (touch/pen, перехват жеста): drag гаснет как pointerup,
      // иначе dragging/слушатели живут до случайного pointerup и коммитят
      // устаревшую ширину (вердикт валидатора #42).
      window.addEventListener('pointercancel', onUp);
    },
    [edge, minW, paneRef, storeKey],
  );

  return { width: effectiveW, onDividerDown, dragging };
}
