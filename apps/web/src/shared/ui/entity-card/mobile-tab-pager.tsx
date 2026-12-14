import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@nodus/ui/lib/utils';
import { SurfaceVisibilityProvider } from '../../lib/surface-visibility.js';

import { revealTab } from '../../lib/reveal-tab.js';
import { MobileTabStrip, type MobileTabItem } from './mobile-tab-strip.js';
import {
  PAGER_EASE,
  setIndicatorGeometry,
  tabButtonRect,
  useTabPagerGesture,
} from './use-tab-pager-gesture.js';

export type { MobileTabItem };

export interface MobileTabPagerProps {
  /** Доступная подпись полосы вкладок (`aria-label`). */
  label: string;
  /** Упорядоченный список видимых вкладок. */
  tabs: readonly MobileTabItem[];
  /** Идентификатор активной вкладки. */
  activeId: string;
  /** Смена активной вкладки (по тапу или завершённому свайпу). */
  onTabChange: (tabId: string) => void;
  /** Рендер содержимого конкретной вкладки. */
  renderPanel: (tabId: string) => ReactNode;
  /** Опциональные кнопки справа от полосы вкладок (инфо чата, дерево связей). */
  trailing?: ReactNode;
  /** Сохранять посещённые вкладки смонтированными (не теряется скролл и черновик чата). */
  keepMounted?: boolean;
  /** Дополнительный класс корневого контейнера. */
  className?: string;
}

/** Длительность плавного перехода при тапе по кнопке вкладки (ms, канон iOS/Material 3). */
const TAP_SLIDE_MS = 280;

/**
 * Бесшовный мобильный пейджер вкладок карточки (#1283):
 * - единая полоса вкладок (`h-12`, 48px) со скользящим индикатором активной вкладки;
 * - при горизонтальном свайпе обе соседние страницы реально видны рядом: уходящая плавно
 *   затемняется (`--swipe-scrim`), входящая плавно высветляется до 100%, без скроллбаров
 *   и пустых щелей;
 * - при тапе по вкладке контент меняется мгновенно, а уходящая страница мягко доигрывает
 *   короткий кросс-слайд (совместимо со всеми синхронными тестами);
 * - посещённые вкладки сохраняются смонтированными (`keepMounted`) с `inert`, чтобы не
 *   терялись скролл, фильтры, черновик чата и открытые вложения.
 */
export function MobileTabPager({
  label,
  tabs,
  activeId,
  onTabChange,
  renderPanel,
  trailing,
  keepMounted = true,
  className,
}: MobileTabPagerProps) {
  const activeIndex = Math.max(
    0,
    tabs.findIndex((t) => t.id === activeId),
  );
  const effectiveId = tabs[activeIndex]?.id ?? activeId;

  const [mountedIds, setMountedIds] = useState<string[]>(() => (effectiveId ? [effectiveId] : []));
  const [dragNeighbor, setDragNeighbor] = useState<{ index: number; dir: 1 | -1 } | null>(null);
  const [tapExit, setTapExit] = useState<{ id: string; dir: 1 | -1 } | null>(null);

  const stripRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const curPaneRef = useRef<HTMLDivElement>(null);
  const curScrimRef = useRef<HTMLDivElement>(null);
  const nextPaneRef = useRef<HTMLDivElement>(null);
  const nextScrimRef = useRef<HTMLDivElement>(null);
  const exitPaneRef = useRef<HTMLDivElement>(null);
  const exitScrimRef = useRef<HTMLDivElement>(null);
  const tapTimerRef = useRef<number | null>(null);
  const committedBySwipeRef = useRef(false);
  const prevActiveRef = useRef({ id: effectiveId, index: activeIndex });

  const neighborId = dragNeighbor !== null ? (tabs[dragNeighbor.index]?.id ?? null) : null;

  // Добавляем активную и подтянутую свайпом вкладку в набор смонтированных.
  const ensureMounted = (id: string | null) => {
    if (!id) return;
    setMountedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };
  if (effectiveId && !mountedIds.includes(effectiveId)) {
    setMountedIds((prev) => (prev.includes(effectiveId) ? prev : [...prev, effectiveId]));
  }
  if (neighborId && !mountedIds.includes(neighborId)) {
    setMountedIds((prev) => (prev.includes(neighborId) ? prev : [...prev, neighborId]));
  }

  const handleCommitIndex = useCallback(
    (nextIdx: number) => {
      const next = tabs[nextIdx];
      if (!next) {
        setDragNeighbor(null);
        return;
      }
      committedBySwipeRef.current = true;
      onTabChange(next.id);
    },
    [onTabChange, tabs],
  );

  const { frameRef, applyFrame, clearPaneStyles, cancelSettle } = useTabPagerGesture({
    viewportRef,
    stripRef,
    indicatorRef,
    curPaneRef,
    curScrimRef,
    nextPaneRef,
    nextScrimRef,
    tabCount: tabs.length,
    activeIndex,
    onNeighborChange: (next) => {
      if (next) {
        setTapExit(null);
        if (tabs[next.index]) ensureMounted(tabs[next.index]!.id);
      }
      setDragNeighbor(next);
    },
    onCommitIndex: handleCommitIndex,
  });

  // Сразу после маунта соседа применяем актуальный кадр драга — 0 кадров вспышки на x=0.
  useLayoutEffect(() => {
    if (dragNeighbor !== null && frameRef.current) {
      applyFrame(frameRef.current, dragNeighbor.index);
    }
  }, [applyFrame, dragNeighbor, frameRef]);

  // Реакция на смену активной вкладки: прокрутка полосы, синхронизация индикатора и плавный слайд на тапе.
  useLayoutEffect(() => {
    const prev = prevActiveRef.current;
    prevActiveRef.current = { id: effectiveId, index: activeIndex };

    revealTab(stripRef.current?.querySelector('[aria-selected=true]'));

    if (committedBySwipeRef.current) {
      committedBySwipeRef.current = false;
      clearPaneStyles();
      setDragNeighbor(null);
      setTapExit(null);
      const rect = tabButtonRect(stripRef.current, activeIndex);
      if (rect) setIndicatorGeometry(indicatorRef.current, rect.left, rect.width, 'none');
      return;
    }

    const rect = tabButtonRect(stripRef.current, activeIndex);
    if (rect) {
      const changed = prev.id !== effectiveId;
      setIndicatorGeometry(
        indicatorRef.current,
        rect.left,
        rect.width,
        changed
          ? `transform ${TAP_SLIDE_MS}ms ${PAGER_EASE}, width ${TAP_SLIDE_MS}ms ${PAGER_EASE}`
          : 'none',
      );
    }

    // Если вкладка сменилась тапом и вьюпорт реальный (не jsdom 0px) — запускаем короткий кросс-слайд.
    const width = viewportRef.current?.clientWidth ?? 0;
    if (prev.id && prev.id !== effectiveId && width > 0 && tabs.some((t) => t.id === prev.id)) {
      if (tapTimerRef.current !== null) window.clearTimeout(tapTimerRef.current);
      const dir: 1 | -1 = activeIndex >= prev.index ? 1 : -1;
      setTapExit({ id: prev.id, dir });
    }
  }, [activeIndex, clearPaneStyles, effectiveId, tabs]);

  // Анимация тапа: уходящая панель мягко затемняется и отъезжает, новая въезжает и высветляется.
  useLayoutEffect(() => {
    if (!tapExit) return;
    const width = viewportRef.current?.clientWidth ?? 0;
    const incoming = curPaneRef.current;
    const incomingScrim = curScrimRef.current;
    const outgoing = exitPaneRef.current;
    const outgoingScrim = exitScrimRef.current;
    if (!incoming || width <= 0) {
      setTapExit(null);
      return;
    }

    const offset = Math.min(width * 0.28, 120);
    incoming.style.transition = 'none';
    incoming.style.transform = `translate3d(${tapExit.dir * offset}px, 0, 0)`;
    if (incomingScrim) {
      incomingScrim.style.transition = 'none';
      incomingScrim.style.opacity = '0.85';
    }
    if (outgoing) {
      outgoing.style.transition = 'none';
      outgoing.style.transform = 'translate3d(0, 0, 0)';
    }
    if (outgoingScrim) {
      outgoingScrim.style.transition = 'none';
      outgoingScrim.style.opacity = '0';
    }

    // Принудительный reflow, чтобы браузер зафиксировал стартовую точку до запуска transition.
    void incoming.offsetWidth;

    const tTransform = `transform ${TAP_SLIDE_MS}ms ${PAGER_EASE}`;
    const tOpacity = `opacity ${TAP_SLIDE_MS}ms ${PAGER_EASE}`;
    incoming.style.transition = tTransform;
    incoming.style.transform = 'translate3d(0, 0, 0)';
    if (incomingScrim) {
      incomingScrim.style.transition = tOpacity;
      incomingScrim.style.opacity = '0';
    }
    if (outgoing) {
      outgoing.style.transition = `${tTransform}, ${tOpacity}`;
      outgoing.style.transform = `translate3d(${-tapExit.dir * offset}px, 0, 0)`;
      outgoing.style.opacity = '0';
    }
    if (outgoingScrim) {
      outgoingScrim.style.transition = tOpacity;
      outgoingScrim.style.opacity = '1';
    }

    const resetTap = () => {
      for (const el of [incoming, outgoing]) {
        if (!el) continue;
        el.style.transition = '';
        el.style.transform = '';
        el.style.opacity = '';
      }
      for (const scrim of [incomingScrim, outgoingScrim]) {
        if (!scrim) continue;
        scrim.style.transition = '';
        scrim.style.opacity = '';
      }
    };

    tapTimerRef.current = window.setTimeout(() => {
      tapTimerRef.current = null;
      resetTap();
      setTapExit(null);
    }, TAP_SLIDE_MS + 20);

    return () => {
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      resetTap();
    };
  }, [tapExit]);

  // Синхронизация индикатора при изменении состава вкладок или ширины экрана.
  useEffect(() => {
    const sync = () => {
      const rect = tabButtonRect(stripRef.current, activeIndex);
      if (rect) setIndicatorGeometry(indicatorRef.current, rect.left, rect.width, 'none');
    };
    sync();
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeIndex, tabs]);

  const visibleIds = keepMounted
    ? mountedIds.filter((id) => tabs.some((t) => t.id === id))
    : [effectiveId, neighborId, tapExit?.id].filter((id, i, arr): id is string =>
        Boolean(id && arr.indexOf(id) === i && tabs.some((t) => t.id === id)),
      );

  return (
    <div className={cn('flex h-full min-w-0 flex-col bg-card', className)}>
      <MobileTabStrip
        label={label}
        tabs={tabs}
        activeId={effectiveId}
        stripRef={stripRef}
        indicatorRef={indicatorRef}
        trailing={trailing}
        onSelect={(tabId) => {
          if (tabId === effectiveId) return;
          cancelSettle();
          setDragNeighbor(null);
          onTabChange(tabId);
        }}
      />

      {/* Сцена вкладок: активная и соседняя едут вплотную с плавным затемнением/высветлением */}
      <div
        ref={viewportRef}
        data-tab-pager=""
        className="relative flex min-h-0 flex-1 overflow-hidden bg-card"
      >
        {visibleIds.map((id) => {
          const isCurrent = id === effectiveId;
          const isNeighbor = !isCurrent && id === neighborId;
          const isExiting = !isCurrent && !isNeighbor && tapExit?.id === id;
          const isDormant = !isCurrent && !isNeighbor && !isExiting;

          return (
            <div
              key={id}
              data-tab-panel={id}
              ref={
                isCurrent ? curPaneRef : isNeighbor ? nextPaneRef : isExiting ? exitPaneRef : null
              }
              aria-hidden={isDormant || undefined}
              inert={isDormant || isNeighbor || isExiting || undefined}
              style={
                isNeighbor && dragNeighbor
                  ? {
                      transform: `translate3d(${dragNeighbor.dir > 0 ? '100%' : '-100%'}, 0, 0)`,
                    }
                  : isDormant
                    ? { contentVisibility: 'hidden' }
                    : undefined
              }
              className={cn(
                'absolute inset-0 flex min-h-0 flex-col overflow-hidden bg-card',
                isCurrent && 'z-10',
                isNeighbor && 'z-10',
                isExiting && 'pointer-events-none z-0',
                isDormant && 'pointer-events-none invisible -z-10',
              )}
            >
              {/* Неактивные/соседние смонтированные вкладки мобильной карточки не читают чат (#1516). */}
              <SurfaceVisibilityProvider visible={isCurrent}>
                {renderPanel(id)}
              </SurfaceVisibilityProvider>
              {/* Слой мягкого затемнения: плавно темнеет на уходящей и высветляется на входящей */}
              {isCurrent || isNeighbor || isExiting ? (
                <div
                  data-swipe-scrim=""
                  ref={isCurrent ? curScrimRef : isNeighbor ? nextScrimRef : exitScrimRef}
                  aria-hidden
                  className={cn(
                    'pointer-events-none absolute inset-0 z-20 bg-(--swipe-scrim)',
                    isNeighbor ? 'opacity-100' : 'opacity-0',
                  )}
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
