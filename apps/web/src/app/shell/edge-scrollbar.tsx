import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { cn } from '@nodus/ui/lib/utils';
import { usePortalTabsStore } from '../../features/portal-tabs/model/tabs-store.js';
import { isDesktopShell } from '../../shared/desktop/desktop-bridge.js';
import {
  hasActiveTabRouterAdapter,
  useActiveTabLocation,
} from '../../shared/lib/active-tab-router.js';
import { uiPx } from '../../shared/ui/ui-scale.js';

const THUMB_MIN = uiPx(40);
const TRACK_W = uiPx(8); // щель периметра справа (mr-2 служебной полосы)
const THUMB_W = uiPx(4);

function metrics(el: HTMLElement) {
  const total = el.scrollHeight;
  const view = el.clientHeight;
  return { total, view, overflow: total > view + 1 };
}

/**
 * Ползунок прокрутки страницы — В ПРАВОЙ ЩЕЛИ ПЕРИМЕТРА (правее служебной
 * полосы с аватарками), трек — НА ВСЮ ВЫСОТУ ЭКРАНА, хотя управляет он
 * скроллером страницы внутри мягкой рамы (вердикт владельца 14.09.2026
 * ночью: «там как раз есть место справа от аватарок»). Нативный вертикальный
 * скроллбар управляемого скроллера скрыт атрибутом `data-edge-scroll`
 * (globals.css; горизонтальный для широких таблиц остаётся); ползунок —
 * оверлей 4px в тон `--scrollbar`, ярче при перетаскивании.
 *
 * Механика: нативный скроллбар нельзя отрисовать вне его контейнера, поэтому
 * ползунок — свой: шелл «усыновляет» главный вертикальный скроллер страницы
 * (самый большой прокручиваемый элемент внутри #content; узкие панели вроде
 * списка бесед и колонок канбана не подходят по площади), слушает его scroll
 * и ResizeObserver контента; прокрутка любой другой подходящей области
 * внутри #content усыновляет её на лету. Догрузка данных без скролла/resize
 * ловится MutationObserver'ом на #content с rAF-гейтом — усыновление до
 * ближайшего кадра, иначе родной скроллбар успевает показаться на краю
 * скроллера и «перепрыгнуть» в щель (баг-вердикт 15.09.2026, gotchas).
 * Drag ползунка и клик по треку пишут scrollTop усыновлённого скроллера.
 */
export function EdgeScrollbar() {
  const activeTabLoc = useActiveTabLocation();
  const routePathname = useRouterState({ select: (s) => s.location.pathname });
  const routeSearchStr = useRouterState({ select: (s) => s.location.searchStr });
  const activeTabId = usePortalTabsStore((s) => s.activeId);
  const useDesktopAdapter = isDesktopShell() && hasActiveTabRouterAdapter();
  const pathname = useDesktopAdapter ? activeTabLoc.pathname : routePathname;
  const searchStr = useDesktopAdapter ? activeTabLoc.searchStr : routeSearchStr;
  const scrollerRef = useRef<HTMLElement | null>(null);
  const roRef = useRef<ResizeObserver | null>(null);
  const dragRef = useRef<{ startY: number; startScroll: number } | null>(null);
  const [view, setView] = useState({ thumb: 0, top: 0, visible: false });
  const [dragging, setDragging] = useState(false);
  // Мессенджер (раунд 4) — оконное приложение внутри рамы: страница ростом
  // в окно, своего «скроллера страницы» НЕТ, у лент чата свои скроллбары.
  // Усыновление ленты рисовало ползунок периметра «на весь экран» рядом с
  // родным скроллбаром ленты — «два вертикальных скролла» (вердикт раунда 4).
  // Реф, а не замыкание: pick/scroll-обработчики живут дольше рендера.
  const chatPageRef = useRef(false);
  chatPageRef.current = pathname.startsWith('/chat');

  const sync = useCallback(() => {
    const el = scrollerRef.current;
    const {
      total,
      view: client,
      overflow,
    } = el ? metrics(el) : { total: 0, view: 0, overflow: false };
    if (!el || !overflow) {
      setView((s) => (s.visible ? { thumb: 0, top: 0, visible: false } : s));
      return;
    }
    const track = window.innerHeight;
    const thumb = Math.max(THUMB_MIN, (client / total) * track);
    const top = (el.scrollTop / (total - client)) * (track - thumb);
    setView({ thumb, top, visible: true });
  }, []);

  const adopt = useCallback(
    (el: HTMLElement | null) => {
      const prev = scrollerRef.current;
      if (el === prev) return;
      if (prev) {
        delete prev.dataset.edgeScroll;
        prev.removeEventListener('scroll', sync);
      }
      roRef.current?.disconnect();
      roRef.current = null;
      scrollerRef.current = el;
      if (el) {
        el.dataset.edgeScroll = 'true';
        el.addEventListener('scroll', sync, { passive: true });
        // Контент растёт (данные догружаются) без изменения коробки скроллера —
        // следим за его первым ребенком: длина ползунка остаётся честной.
        const child = el.firstElementChild;
        if (child) {
          roRef.current = new ResizeObserver(sync);
          roRef.current.observe(child);
        }
      }
      sync();
    },
    [sync],
  );

  /** Главный скроллер страницы: самый большой по площади прокручиваемый
   *  элемент внутри #content (узкие панели — список бесед, колонки канбана —
   *  не «страница» и ползунка периметра не получают). Кандидаты — по
   *  классам-признакам скроллеров (prefilter: полный обход поддерева с
   *  getComputedStyle на каждый DOM-чих дорог — MutationObserver ниже зовёт
   *  pick на догрузку данных чуть не покадрово). */
  const pick = useCallback(() => {
    if (chatPageRef.current) {
      adopt(null);
      return;
    }
    const content = document.getElementById('content');
    if (!content) {
      adopt(null);
      return;
    }
    const cr = content.getBoundingClientRect();
    let best: HTMLElement | null = null;
    let bestArea = 0;
    const candidates = content.querySelectorAll<HTMLElement>(
      '.overflow-y-auto, .overflow-y-scroll, .overflow-auto, .overflow-scroll, [data-edge-scroll]',
    );
    for (const el of candidates) {
      if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY)) continue;
      if (!metrics(el).overflow) continue;
      const r = el.getBoundingClientRect();
      if (r.height < cr.height * 0.7 || r.width < cr.width * 0.6) continue;
      const area = r.width * r.height;
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    }
    adopt(best);
  }, [adopt]);

  // Прокрутили другую подходящую область внутри контента — усыновляем её
  // (кроме мессенджера: там усыновления нет вовсе, см. chatPageRef).
  useEffect(() => {
    const onScroll = (event: Event) => {
      const target = event.target;
      const content = document.getElementById('content');
      if (chatPageRef.current) return;
      if (!(target instanceof HTMLElement) || !content?.contains(target)) return;
      if (target === scrollerRef.current) {
        sync();
        return;
      }
      const cr = content.getBoundingClientRect();
      const r = target.getBoundingClientRect();
      if (r.height < cr.height * 0.7 || r.width < cr.width * 0.6) return;
      if (/(auto|scroll)/.test(getComputedStyle(target).overflowY) && metrics(target).overflow) {
        adopt(target);
      }
    };
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', onScroll, true);
  }, [adopt, sync]);

  // Смена маршрута/активной вкладки/размера/догрузка данных — пересбор кандидата и геометрии.
  useEffect(() => {
    pick();
    const t1 = window.setTimeout(pick, 300);
    const t2 = window.setTimeout(pick, 1200);
    window.addEventListener('resize', sync);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.removeEventListener('resize', sync);
    };
  }, [pathname, searchStr, activeTabId, pick, sync]);

  // Догрузка данных растит контент БЕЗ скролла и resize окна: следим за DOM
  // активного `#content` (при смене вкладки `#content` переезжает в новый DOM-узел, Р13).
  useEffect(() => {
    const content = document.getElementById('content');
    if (!content) return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        pick();
      });
    });
    mo.observe(content, { childList: true, subtree: true });
    return () => {
      mo.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [pick, activeTabId]);

  useEffect(() => () => roRef.current?.disconnect(), []);

  function scrollByFraction(fraction: number) {
    const el = scrollerRef.current;
    if (!el) return;
    const { total, view: client } = metrics(el);
    el.scrollTop = fraction * (total - client);
  }

  function onThumbDown(event: React.PointerEvent<HTMLDivElement>) {
    event.stopPropagation();
    event.preventDefault();
    const el = scrollerRef.current;
    if (!el) return;
    dragRef.current = { startY: event.clientY, startScroll: el.scrollTop };
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onThumbMove(event: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    const el = scrollerRef.current;
    if (!drag || !el) return;
    const { total, view: client } = metrics(el);
    const track = window.innerHeight;
    const thumb = Math.max(THUMB_MIN, (client / total) * track);
    const delta = ((event.clientY - drag.startY) / (track - thumb)) * (total - client);
    el.scrollTop = drag.startScroll + delta;
  }

  function onThumbUp(event: React.PointerEvent<HTMLDivElement>) {
    dragRef.current = null;
    setDragging(false);
    event.currentTarget.releasePointerCapture(event.pointerId);
  }

  function onTrackDown(event: React.PointerEvent<HTMLDivElement>) {
    // Клик по треку мимо ползунка — прыжок страницей к месту клика.
    const track = window.innerHeight;
    scrollByFraction((event.clientY - view.thumb / 2) / (track - view.thumb));
  }

  if (!view.visible) return null;
  return (
    // Визуальный дублёр скроллбара (скин над реальным скроллером #content):
    // role="scrollbar" без полного ARIA-виджета — дезинформация для СЧ
    // (аудит #45); скролл доступен нативно на самой области — прячем декор.
    // data-slot — якорь регресс-ассерта «на /chat ползунка периметра нет».
    <div
      aria-hidden="true"
      data-slot="edge-scrollbar"
      className="fixed inset-y-0 right-0 z-40"
      style={{ width: TRACK_W }}
      onPointerDown={onTrackDown}
    >
      <div
        onPointerDown={onThumbDown}
        onPointerMove={onThumbMove}
        onPointerUp={onThumbUp}
        onPointerCancel={onThumbUp}
        className={cn(
          'absolute rounded-full transition-colors',
          dragging ? 'bg-foreground/40' : 'bg-[var(--scrollbar)] hover:bg-foreground/30',
        )}
        style={{
          width: THUMB_W,
          right: (TRACK_W - THUMB_W) / 2,
          height: view.thumb,
          transform: `translateY(${view.top}px)`,
        }}
      />
    </div>
  );
}
