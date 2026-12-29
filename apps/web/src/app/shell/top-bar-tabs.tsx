import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronDown, Plus } from 'lucide-react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { openInNewTab } from '../../shared/lib/tab-bridge.js';
import { TabUnreadBadge } from '../../shared/chat/tab-unread-badge.js';
import { CIRCUIT_REMEASURE } from './circuit-geometry.js';
import type { NavModuleDef, NavTabDef } from './nav-registry.js';
import { fitTopBarTabs, TOP_BAR_MORE_WIDTH_FALLBACK } from './top-bar-tabs-overflow.js';

export interface TopBarTabItem {
  tab: NavTabDef;
  active: boolean;
  unread?: UnreadBuckets;
}

/** Объединяет текущие search-параметры маршрута с параметрами вкладки, сохраняя разрешённые ключи (#1970). */
function mergeTabSearch(prev: Record<string, unknown>, tab: NavTabDef): Record<string, unknown> {
  if (!tab.preserveSearchKeys?.length) return { ...tab.search };
  const next: Record<string, unknown> = {};
  for (const key of tab.preserveSearchKeys) {
    if (prev[key] !== undefined && prev[key] !== '') {
      next[key] = prev[key];
    }
  }
  return { ...next, ...tab.search };
}

/** Адрес моно-вкладки для новой вкладки (pathname+search, как Link строит, #1970). */
function tabUrl(module: NavModuleDef, tab: NavTabDef, currentSearch?: URLSearchParams): string {
  const base = tab.to ?? module.to;
  const params = new URLSearchParams();
  if (currentSearch && tab.preserveSearchKeys?.length) {
    for (const key of tab.preserveSearchKeys) {
      const value = currentSearch.get(key);
      if (value !== null && value !== '') params.set(key, value);
    }
  }
  for (const [key, value] of Object.entries(tab.search)) {
    params.set(key, value);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

const TAB_LINK_CLASS =
  'relative flex h-full shrink-0 items-center px-4 text-sm font-medium transition-colors';

interface TopBarTabsLayout {
  measured: boolean;
  visibleCount: number;
}

/**
 * Полоса моно-вкладок TopBar (#1881): фактическая ширина вкладок измеряется
 * скрытым рядом, и при нехватке места хвост сворачивается в меню «Ещё» с
 * ChevronDown. Подписи вкладок не сжимаются и не обрезаются до одной буквы;
 * активная скрытая вкладка подсвечивает «Ещё» и становится портом контура,
 * чтобы вспышка/точка фокуса оставались на месте (см. `data-tab-port`).
 */
export function TopBarTabs({
  module,
  items,
  search,
  inShell,
}: {
  module: NavModuleDef;
  items: readonly TopBarTabItem[];
  /** Текущие query-параметры маршрута для сохранения `preserveSearchKeys` (#1970). */
  search?: URLSearchParams;
  inShell: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const measureRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const moreMeasureRef = useRef<HTMLSpanElement | null>(null);
  const containerWidthRef = useRef(0);
  const widthsRef = useRef<number[]>([]);
  const moreWidthRef = useRef(0);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // В state — только итог раскладки. Числовая ширина рейки меняется каждый
  // кадр анимации; держим её в ref, чтобы не перерисовывать полосу, пока
  // visibleCount не изменился (#2002).
  const layoutRef = useRef<TopBarTabsLayout>({
    measured: false,
    visibleCount: items.length,
  });
  const [layout, setLayout] = useState<TopBarTabsLayout>(layoutRef.current);
  // Скрытый ряд замера нужен только при реальной ширине полосы (в jsdom её
  // нет — лишние aria-hidden дубли бейджей ломали бы запросы по тексту).
  const hasWidthRef = useRef(false);
  const [hasWidth, setHasWidth] = useState(false);
  // Догрузка Onest Variable меняет метрики вкладок: перечитываем ширины один
  // раз после fonts.ready, как в use-fitted-columns (иначе остаёмся на fallback).
  const [fontsSettled, setFontsSettled] = useState(false);
  useEffect(() => {
    if (fontsSettled) return;
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    if (!fonts) return;
    let alive = true;
    void fonts.ready.then(() => {
      if (alive) setFontsSettled(true);
    });
    return () => {
      alive = false;
    };
  }, [fontsSettled]);

  const recomputeLayout = useCallback(() => {
    const currentItems = itemsRef.current;
    const widths = widthsRef.current;
    const containerWidth = containerWidthRef.current;
    const measured =
      containerWidth > 0 &&
      widths.length === currentItems.length &&
      widths.some((width) => width > 0);
    const visibleCount = measured
      ? fitTopBarTabs(widths, containerWidth, moreWidthRef.current || TOP_BAR_MORE_WIDTH_FALLBACK)
      : currentItems.length;
    const prev = layoutRef.current;
    if (prev.measured === measured && prev.visibleCount === visibleCount) return;
    const next = { measured, visibleCount };
    layoutRef.current = next;
    setLayout(next);
  }, []);

  useLayoutEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const applyWidth = (layoutWidth?: number) => {
      const next = Math.round(layoutWidth ?? element.offsetWidth);
      if (next === containerWidthRef.current) return;
      containerWidthRef.current = next;
      if (next > 0 && !hasWidthRef.current) {
        hasWidthRef.current = true;
        setHasWidth(true);
      }
      recomputeLayout();
    };
    applyWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[0]?.borderBoxSize?.[0];
      applyWidth(box?.inlineSize ?? element.offsetWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [recomputeLayout]);

  const measureKey = items
    .map(({ tab, unread }) => `${tab.id}\u0000${tab.label}\u0000${JSON.stringify(unread ?? null)}`)
    .join('\u0001');

  // Измеряем все вкладки в скрытом ряду с теми же шрифтами/отступами/бейджами,
  // что и видимые; пересчёт только при смене подписей/бейджей, ширины полосы
  // или кнопки «Ещё» — без лишних layout-чтений на каждом рендере.
  useLayoutEffect(() => {
    const currentItems = itemsRef.current;
    const next = currentItems.map((_, index) =>
      Math.round(measureRefs.current[index]?.offsetWidth ?? 0),
    );
    const nextMore = Math.round(moreMeasureRef.current?.offsetWidth ?? 0);
    const prev = widthsRef.current;
    const widthsChanged = prev.length !== next.length || prev.some((width, i) => width !== next[i]);
    const moreChanged = moreWidthRef.current !== nextMore;
    if (widthsChanged) widthsRef.current = next;
    if (moreChanged) moreWidthRef.current = nextMore;
    if (widthsChanged || moreChanged) recomputeLayout();
    // measureKey кодирует все поля скрытого ряда, влияющие на ширину.
  }, [fontsSettled, hasWidth, measureKey, recomputeLayout]);

  const visibleCount = Math.min(layout.visibleCount, items.length);
  const hidden = items.slice(visibleCount);
  const activeHidden = hidden.find((item) => item.active);

  useLayoutEffect(() => {
    window.dispatchEvent(new Event(CIRCUIT_REMEASURE));
  }, [visibleCount, activeHidden?.tab.id, module.id]);

  const renderVisibleTab = ({ tab, active, unread }: TopBarTabItem) => {
    const link = (
      <Link
        key={tab.id}
        to={tab.to ?? module.to}
        search={tab.preserveSearchKeys?.length ? (prev) => mergeTabSearch(prev, tab) : tab.search}
        data-tab-port
        data-active={active ? 'true' : undefined}
        className={cn(
          TAB_LINK_CLASS,
          active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground/80',
        )}
        // Средний клик — «Открыть в новой вкладке» (только в оболочке:
        // в браузере штатный middle-click ссылки; preventDefault
        // гасит автоскролл и перехват target=_blank оболочки).
        onMouseDown={(event) => {
          if (inShell && event.button === 1) event.preventDefault();
        }}
        onAuxClick={(event) => {
          if (event.defaultPrevented || !inShell || event.button !== 1) return;
          event.preventDefault();
          openInNewTab(tabUrl(module, tab, search), { focus: false });
        }}
      >
        <span data-tab-label className="whitespace-nowrap">
          {tab.label}
        </span>
        <TabUnreadBadge unread={unread} />
      </Link>
    );
    // ПКМ по моно-вкладке — пункт «Открыть в новой вкладке»; в
    // браузере родное меню ссылки (обёртки нет).
    return inShell ? (
      <ContextMenu key={tab.id}>
        <ContextMenuTrigger asChild>{link}</ContextMenuTrigger>
        <ContextMenuContent className="w-56">
          <ContextMenuItem
            onClick={() => openInNewTab(tabUrl(module, tab, search), { focus: false })}
          >
            <Plus className="size-4" strokeWidth={1.75} />
            {ui.desktop.tabOpenInNew}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    ) : (
      link
    );
  };

  return (
    <div ref={wrapRef} className="relative flex h-full min-w-0 flex-1 items-center">
      <nav className="flex h-full min-w-0 flex-1 items-center overflow-x-auto overflow-y-hidden">
        {items.slice(0, visibleCount).map(renderVisibleTab)}
        {hidden.length > 0 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                data-tab-port={activeHidden ? '' : undefined}
                data-active={activeHidden ? 'true' : undefined}
                data-tab-label={activeHidden ? activeHidden.tab.label : undefined}
                aria-label={
                  activeHidden
                    ? `${ui.topbar.moreTabs}: ${activeHidden.tab.label}`
                    : ui.topbar.moreTabs
                }
                className={cn(
                  TAB_LINK_CLASS,
                  'gap-1 data-[state=open]:text-foreground',
                  activeHidden
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:text-foreground/80',
                )}
              >
                <span className="whitespace-nowrap">{ui.topbar.moreTabs}</span>
                <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-48">
              {hidden.map(({ tab, active, unread }) => (
                <DropdownMenuItem
                  key={tab.id}
                  asChild
                  className={cn(active && 'bg-accent font-medium text-foreground')}
                >
                  <Link
                    to={tab.to ?? module.to}
                    search={
                      tab.preserveSearchKeys?.length
                        ? (prev) => mergeTabSearch(prev, tab)
                        : tab.search
                    }
                    aria-current={active ? 'page' : undefined}
                    className="flex w-full items-center gap-2"
                  >
                    <span className="whitespace-nowrap">{tab.label}</span>
                    <TabUnreadBadge unread={unread} />
                  </Link>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </nav>

      {/* Скрытый ряд для замера natural-ширины вкладок и кнопки «Ещё».
          Невидим и не занимает места; без ширины (jsdom) все вкладки и так видны. */}
      {hasWidth ? (
        <div
          aria-hidden
          className="pointer-events-none invisible absolute top-0 left-0 flex h-0 overflow-hidden"
        >
          {items.map(({ tab, unread }, index) => (
            <span
              key={tab.id}
              ref={(node) => {
                measureRefs.current[index] = node;
              }}
              className={cn(TAB_LINK_CLASS, 'pointer-events-none')}
            >
              <span className="whitespace-nowrap">{tab.label}</span>
              <TabUnreadBadge unread={unread} />
            </span>
          ))}
          <span ref={moreMeasureRef} className={cn(TAB_LINK_CLASS, 'pointer-events-none gap-1')}>
            <span className="whitespace-nowrap">{ui.topbar.moreTabs}</span>
            <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          </span>
        </div>
      ) : null}
    </div>
  );
}
