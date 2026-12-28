import { useCallback, useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';

import {
  EDGE_DELAY_MS,
  PAN_THRESHOLD_PX,
  edgeHit,
  edgeSpeed,
  scrollRoom,
  type EdgeSide,
  type ScrollRoom,
} from '../../lib/board/edge-scroll.js';

/** Контролы шапок колонок («+», «⋯», инпут переименования): наведение на них
 *  у края доску не листает — меню крайней колонки не уезжает из-под курсора. */
const HEADER_CONTROL = 'header button, header input, header [role="button"]';
/** Всё интерактивное (карточки — кнопки, их тянет dnd-kit): тут drag-to-pan
 *  не начинается, только с «фона» доски и пустоты колонок. */
const INTERACTIVE =
  'button, a, input, textarea, select, [role="button"], [role="menuitem"], [contenteditable="true"]';
/** Шаг прокрутки при `WheelEvent.DOM_DELTA_LINE` (классические мыши/Firefox), px. */
const WHEEL_LINE_PX = 32;
/** Доля видимой зоны на клик по кнопке-стрелке края. */
const PAGE_SCROLL_RATIO = 0.75;
/** Короткая пауза hover-скролла после клика по стрелке, чтобы не перебить smooth `scrollBy`, мс. */
const CLICK_COOLDOWN_MS = 350;
/** Селектор краевой зоны-стрелки (`EdgeHints`), лежащей сиблингом скролл-контейнера (#1883). */
const EDGE_HINT_SELECTOR = '[data-edge-hint]';

/** Обработчики указателя для кликабельных кнопок-стрелок `EdgeHints` (сохраняют hover-скролл поверх `pointer-events-auto`). */
export interface EdgeHintPointerHandlers {
  onPointerEnter: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
}

interface Pan {
  pointerId: number;
  startX: number;
  startLeft: number;
  active: boolean;
}

function clearLoop(loop: { timer: number; frame: number }) {
  window.clearTimeout(loop.timer);
  cancelAnimationFrame(loop.frame);
  loop.timer = 0;
  loop.frame = 0;
}

const sameRoom = (a: ScrollRoom, b: ScrollRoom) => a.left === b.left && a.right === b.right;

/**
 * Горизонтальная навигация широкой доски и таблиц (#366, #1836):
 * (1) прокрутка подводом курсора к краю — зона 48px, пауза 200мс, квадратичный
 *     разгон к кромке, стоп при уходе курсора и у конца (движение всегда плавное);
 * (2) `Shift + колесо мыши` — горизонтальная прокрутка на обычной Windows-мышке
 *     без дублирования нативного `deltaX` (непассивный `wheel`-слушатель);
 * (3) `scrollPage(side)` — плавное перелистывание по клику на стрелку края;
 * (4) drag-to-pan фона зажатой левой кнопкой (для канбана; в таблицах `pan: false`).
 *
 * Следит `ResizeObserver`-ом и за самим скролл-контейнером, и за его внутренним
 * листом контента (`firstElementChild`), чтобы ресайз колонок мгновенно обновлял
 * флаги `room` (тени и кнопки прокрутки).
 */
export function useBoardEdgeScroll(
  ref: RefObject<HTMLDivElement | null>,
  {
    pan: panEnabled = true,
    mounted = true,
    insetLeft = 0,
    shiftWheel = true,
    trackViewportWidth = true,
  }: {
    pan?: boolean;
    /** Контейнер смонтирован (таблица без скелета/пустого состояния):
     *  смена флага переподписывает слежение за прокруткой. */
    mounted?: boolean;
    /** Ширина закреплённой слева колонки, px (число или ref): левая горячая
     *  зона начинается правее неё (#1006, #1836). */
    insetLeft?: number | RefObject<number>;
    /** Переводить `Shift + колесо мыши` (`deltaY`) в горизонтальную прокрутку. */
    shiftWheel?: boolean;
    /** Держать `viewportWidth` в state (нужен таблицам); доска ширину не читает —
     *  на каждом кадре анимации реек не перерисовываем обёртку вхолостую (#1957). */
    trackViewportWidth?: boolean;
  } = {},
) {
  const [room, setRoom] = useState<ScrollRoom>({ left: false, right: false });
  const [hot, setHot] = useState<EdgeSide | null>(null);
  const [panning, setPanning] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(0);

  const hitRef = useRef<{ side: EdgeSide; depth: number } | null>(null);
  // Таймер паузы и кадр плавной прокрутки.
  const loopRef = useRef({ timer: 0, frame: 0 });
  const panRef = useRef<Pan | null>(null);
  // Метка паузы после клика по стрелке, чтобы микро-сдвиг курсора не перебивал `scrollBy`.
  const clickCooldownUntilRef = useRef(0);

  // Флаги «есть куда листать»: скролл, ресайз контейнера и ресайз внутреннего
  // листа контента (`firstElementChild` — рост ширины колонок таблицы, #1836).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let observedChild: Element | null = null;
    const update = () => {
      const next = scrollRoom(el.scrollLeft, el.clientWidth, el.scrollWidth);
      setRoom((prev) => (sameRoom(prev, next) ? prev : next));
      if (trackViewportWidth) {
        setViewportWidth((prev) => (prev === el.clientWidth ? prev : el.clientWidth));
      }
    };
    const resize = new ResizeObserver(update);
    const syncChildObserver = () => {
      const nextChild = el.firstElementChild;
      if (nextChild === observedChild) return;
      if (observedChild) resize.unobserve(observedChild);
      observedChild = nextChild;
      if (observedChild) resize.observe(observedChild);
    };

    resize.observe(el);
    syncChildObserver();
    update();
    el.addEventListener('scroll', update, { passive: true });
    const columns = new MutationObserver(() => {
      syncChildObserver();
      update();
    });
    columns.observe(el, { childList: true });
    return () => {
      el.removeEventListener('scroll', update);
      resize.disconnect();
      columns.disconnect();
    };
  }, [ref, mounted, trackViewportWidth]);

  // `Shift + колесо мыши` — горизонтальный скролл (непассивный слушатель:
  // React `onWheel` пассивен и игнорирует `preventDefault`, #1836).
  useEffect(() => {
    const el = ref.current;
    if (!el || !shiftWheel) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.shiftKey || event.ctrlKey || event.metaKey) return;
      if (el.scrollWidth - el.clientWidth <= 1) return;
      // Если браузер/ОС уже преобразовали Shift+колесо в горизонтальную ось
      // (`deltaX !== 0`), не дублируем сдвиг — отдаём нативной прокрутке.
      if (event.deltaY === 0 || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      event.preventDefault();
      const scale =
        event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? el.clientWidth : 1;
      el.scrollLeft += event.deltaY * scale;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref, mounted, shiftWheel]);

  const stop = useCallback(() => {
    clearLoop(loopRef.current);
    hitRef.current = null;
    setHot(null);
  }, []);

  const readInsetLeft = useCallback(
    () => (typeof insetLeft === 'number' ? insetLeft : (insetLeft.current ?? 0)),
    [insetLeft],
  );

  /** Плавное пролистывание широкой области на ~75% видимой ширины по клику стрелки. */
  const scrollPage = useCallback(
    (side: EdgeSide) => {
      const el = ref.current;
      if (!el) return;
      stop();
      clickCooldownUntilRef.current = performance.now() + CLICK_COOLDOWN_MS;
      const visible = Math.max(0, el.clientWidth - readInsetLeft());
      const step = Math.max(160, Math.round(visible * PAGE_SCROLL_RATIO));
      const delta = side === 'left' ? -step : step;
      if (typeof el.scrollBy === 'function') {
        el.scrollBy({ left: delta, behavior: 'smooth' });
      } else {
        el.scrollLeft += delta;
      }
    },
    [ref, readInsetLeft, stop],
  );

  useEffect(() => {
    const loop = loopRef.current;
    return () => clearLoop(loop);
  }, []);

  const start = () => {
    const loop = loopRef.current;
    loop.timer = 0;
    const el = ref.current;
    if (!el || !hitRef.current) return;
    const canGo = (side: EdgeSide) =>
      scrollRoom(el.scrollLeft, el.clientWidth, el.scrollWidth)[side];

    // Дробная позиция копится в переменной: scrollLeft снапается к
    // device-px, и медленный старт (≈4px/кадр при --ui-scale) терял бы шаги.
    let pos = el.scrollLeft;
    let last = performance.now();
    const frame = (now: number) => {
      const hit = hitRef.current;
      if (!hit || !canGo(hit.side)) return stop();
      const dt = Math.min(32, now - last);
      last = now;
      if (Math.abs(el.scrollLeft - pos) > 2) pos = el.scrollLeft;
      pos += (hit.side === 'left' ? -1 : 1) * edgeSpeed(hit.depth) * dt;
      el.scrollLeft = pos;
      loop.frame = requestAnimationFrame(frame);
    };
    loop.frame = requestAnimationFrame(frame);
  };

  const trackEdge = (e: PointerEvent<HTMLElement>) => {
    const el = ref.current;
    const target = e.target as Element;
    if (!el || e.pointerType !== 'mouse' || e.buttons !== 0 || target.closest(HEADER_CONTROL)) {
      if (hitRef.current) stop();
      return;
    }
    if (performance.now() < clickCooldownUntilRef.current) return;
    const room = scrollRoom(el.scrollLeft, el.clientWidth, el.scrollWidth);
    // Ранний выход (#1431): если горизонтального скролла нет, не вызываем getBoundingClientRect().
    if (!room.left && !room.right) {
      if (hitRef.current) stop();
      return;
    }
    const bounds = el.getBoundingClientRect();
    const hit = edgeHit(e.clientX, bounds, room, undefined, readInsetLeft());
    if (!hit) {
      if (hitRef.current) stop();
      return;
    }
    // Перескок курсора на другой край — отсчёт паузы заново.
    if (hitRef.current && hitRef.current.side !== hit.side) stop();
    if (!hitRef.current) setHot(hit.side);
    hitRef.current = hit;
    const loop = loopRef.current;
    if (!loop.timer && !loop.frame) {
      loop.timer = window.setTimeout(start, EDGE_DELAY_MS);
    }
  };

  const endPan = () => {
    const pan = panRef.current;
    panRef.current = null;
    if (!pan?.active) return;
    try {
      const el = ref.current;
      // Захват мог уже сняться браузером до `onLostPointerCapture` — проверяем `hasPointerCapture` (W16-28).
      if (el && el.hasPointerCapture?.(pan.pointerId)) {
        el.releasePointerCapture(pan.pointerId);
      }
    } finally {
      setPanning(false);
    }
  };

  const handlers = {
    onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
      stop();
      const el = ref.current;
      if (!panEnabled || !el || e.button !== 0 || e.pointerType !== 'mouse') return;
      if ((e.target as Element).closest(INTERACTIVE)) return;
      panRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startLeft: el.scrollLeft,
        active: false,
      };
    },
    onPointerMove: (e: PointerEvent<HTMLDivElement>) => {
      const pan = panRef.current;
      const el = ref.current;
      if (!pan || !el) return trackEdge(e);
      if (e.pointerId !== pan.pointerId) return;
      // Если левую кнопку отпустили за пределами окна — завершаем панорамирование чисто (W16-28).
      if ((e.buttons & 1) === 0) {
        endPan();
        return;
      }
      const dx = e.clientX - pan.startX;
      if (!pan.active) {
        if (Math.abs(dx) < PAN_THRESHOLD_PX) return;
        pan.active = true;
        try {
          el.setPointerCapture?.(pan.pointerId);
        } catch {
          // Указатель уже неактивен — продолжаем без броска исключения.
        }
        window.getSelection()?.removeAllRanges();
        setPanning(true);
      }
      el.scrollLeft = pan.startLeft - dx;
    },
    onPointerUp: endPan,
    onPointerCancel: endPan,
    onLostPointerCapture: endPan,
    onPointerLeave: (e: PointerEvent<HTMLDivElement>) => {
      // Переход курсора со скроллера на свою сиблинг-кнопку `EdgeHints` не глушит hover-скролл (#1883).
      const next = e.relatedTarget;
      const host = ref.current?.parentElement;
      const movedToHint =
        next instanceof Element &&
        Boolean(host?.contains(next) && next.closest(EDGE_HINT_SELECTOR));
      if (!movedToHint) {
        clickCooldownUntilRef.current = 0;
        if (hitRef.current) stop();
      }
      // Уход указателя до преодоления порога отменяет ожидание панорамирования (W16-28).
      if (panRef.current && !panRef.current.active) panRef.current = null;
    },
  };

  /** Обработчики кнопок-стрелок `EdgeHints`: наведение на кнопку запускает тот же hover-скролл, что и краевая зона (#1883). */
  const hintHandlers: EdgeHintPointerHandlers = {
    onPointerEnter: (e) => trackEdge(e),
    onPointerMove: (e) => trackEdge(e),
    onPointerLeave: (e) => {
      const next = e.relatedTarget;
      const el = ref.current;
      // Переход с кнопки обратно внутрь скролл-контейнера продолжается без рывка и сброса таймера.
      if (el && next instanceof Node && el.contains(next)) return;
      clickCooldownUntilRef.current = 0;
      if (hitRef.current) stop();
    },
    onPointerDown: (e) => {
      e.stopPropagation();
      stop();
    },
  };

  const hintProps = { room, hot, onScrollSide: scrollPage, hintHandlers };

  return { room, hot, panning, viewportWidth, scrollPage, handlers, hintHandlers, hintProps };
}
