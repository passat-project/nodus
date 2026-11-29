import { useCallback, useEffect, useState, type RefObject } from 'react';

/** Доля видимой ширины на клик стрелки: край предыдущего экрана остаётся
 *  в поле зрения — пользователь не теряет место. */
const PAGE = 0.8;

/**
 * Переполнение полосы вкладок (#1083; модель Firefox — MozillaWiki «Tab
 * Overflow»): вкладки сначала сжимаются до минимальной ширины (CSS), не
 * хватило — полоса листается стрелками по краям и колесом мыши, активная
 * вкладка всегда докручивается в видимую зону. Стрелки показываются, только
 * когда есть переполнение; гаснут, когда листать некуда.
 */
export function useTabsOverflow(
  scrollerRef: RefObject<HTMLDivElement | null>,
  activeId: string | null,
  tabs: readonly unknown[],
): { overflow: boolean; canLeft: boolean; canRight: boolean; page: (dir: -1 | 1) => void } {
  const [edges, setEdges] = useState({ overflow: false, canLeft: false, canRight: false });

  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = {
      overflow: max > 1,
      canLeft: el.scrollLeft > 1,
      canRight: el.scrollLeft < max - 1,
    };
    setEdges((prev) =>
      prev.overflow === next.overflow &&
      prev.canLeft === next.canLeft &&
      prev.canRight === next.canRight
        ? prev
        : next,
    );
  }, [scrollerRef]);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    // Колесо: вертикальная прокрутка листает полосу по горизонтали (у мыши
    // нет горизонтального колеса). Не пассивный — иначе preventDefault не
    // остановит прокрутку страницы под панелью.
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) {
        return;
      }
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    if (el.firstElementChild) observer?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', measure);
      el.removeEventListener('wheel', onWheel);
      observer?.disconnect();
    };
  }, [scrollerRef, measure]);

  // Активная вкладка — целиком в видимой зоне (переключение, новая,
  // восстановление после запуска); прокрутка только при необходимости. Любая
  // смена вкладок (закрепление, заголовок) пересчитывает и края стрелок.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || !activeId) return;
    const tab = Array.from(el.querySelectorAll<HTMLElement>('[data-tab-id]')).find(
      (node) => node.dataset.tabId === activeId,
    );
    if (!tab) return;
    // Координаты контента скроллера (offsetLeft считается от positioned-предка
    // — панели оболочки, не от скроллера; замечание валидатора).
    const box = el.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    const left = rect.left - box.left + el.scrollLeft;
    const right = left + rect.width;
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
    measure();
    // Появление стрелок сужает скроллер — докрутка пересчитывается по новой ширине.
  }, [scrollerRef, activeId, tabs, measure, edges.overflow]);

  const page = useCallback(
    (dir: -1 | 1) => {
      const el = scrollerRef.current;
      if (!el) return;
      el.scrollBy({ left: dir * el.clientWidth * PAGE, behavior: 'smooth' });
    },
    [scrollerRef],
  );

  return { ...edges, page };
}
