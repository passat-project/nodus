import { useEffect, useRef, useState } from 'react';
import type { ECharts } from 'echarts/core';
import type { ECBasicOption } from 'echarts/types/dist/shared';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

type EChartsCoreModule = typeof import('echarts/core');

let echartsModulePromise: Promise<EChartsCoreModule> | null = null;

/**
 * Ленивая однократная загрузка tree-shaken `Apache ECharts 6.1` (ADR-0058, #1238, #1466):
 * выносит графический движок в отдельный чанк `echarts-runtime`, общий для
 * дашборда Главной, модуля «Отчёты» и аналитики «Хранилище» (I6).
 * При сетевом сбое или устаревшем хэше чанка сбрасывает кэш промиса для повтора.
 */
function loadEcharts(): Promise<EChartsCoreModule> {
  if (!echartsModulePromise) {
    echartsModulePromise = import('./echarts-runtime.js')
      .then((mod) => mod.echarts)
      .catch((error: unknown) => {
        echartsModulePromise = null;
        throw error;
      });
  }
  return echartsModulePromise;
}

/**
 * Нормализует CSS Color 4 (`rgb(r g b / a)` / `rgba(r g b / a)`) в классический
 * синтаксис `rgb(r, g, b)` / `rgba(r, g, b, a)`, который гарантированно парсит zrender/ECharts.
 */
export function normalizeCssColor(raw: string): string {
  const trimmed = raw.trim();
  const match = /^rgba?\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(
    trimmed,
  );
  if (!match) return trimmed;
  const [, r, g, b, alphaRaw] = match;
  if (!alphaRaw) return `rgb(${r}, ${g}, ${b})`;
  const alpha = alphaRaw.endsWith('%')
    ? Math.max(0, Math.min(1, Number.parseFloat(alphaRaw) / 100))
    : Number.parseFloat(alphaRaw);
  return Number.isFinite(alpha) ? `rgba(${r}, ${g}, ${b}, ${alpha})` : `rgb(${r}, ${g}, ${b})`;
}

/** Палитра и семантические цвета темы «Инструмент», прочитанные из CSS-переменных. */
export interface EChartsThemePalette {
  readonly charts: readonly [string, string, string, string, string, string];
  readonly foreground: string;
  readonly muted: string;
  readonly mutedForeground: string;
  readonly border: string;
  readonly popover: string;
  readonly popoverForeground: string;
  readonly card: string;
  readonly fontFamily: string;
}

const FALLBACK_PALETTE: EChartsThemePalette = {
  charts: ['#4b57c8', '#2a8f6f', '#c98520', '#7e4eb3', '#2383a8', '#c65d3b'],
  foreground: '#16233a',
  muted: '#f1f3f5',
  mutedForeground: '#6b7280',
  border: '#e5e7eb',
  popover: '#fbfaf8',
  popoverForeground: '#16233a',
  card: '#fbfaf8',
  fontFamily: "'Onest Variable', system-ui, sans-serif",
};

/** Читает актуальные вычисленные значения CSS-токенов для текущей темы (light/dark). */
export function readThemePalette(): EChartsThemePalette {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return FALLBACK_PALETTE;
  }
  const style = window.getComputedStyle(document.documentElement);
  const pickColor = (name: string, fallback: string) =>
    normalizeCssColor(style.getPropertyValue(name).trim() || fallback);
  const pickFont = (name: string, fallback: string) =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    charts: [
      pickColor('--chart-1', FALLBACK_PALETTE.charts[0]),
      pickColor('--chart-2', FALLBACK_PALETTE.charts[1]),
      pickColor('--chart-3', FALLBACK_PALETTE.charts[2]),
      pickColor('--chart-4', FALLBACK_PALETTE.charts[3]),
      pickColor('--chart-5', FALLBACK_PALETTE.charts[4]),
      pickColor('--chart-6', FALLBACK_PALETTE.charts[5]),
    ],
    foreground: pickColor('--foreground', FALLBACK_PALETTE.foreground),
    muted: pickColor('--muted', FALLBACK_PALETTE.muted),
    mutedForeground: pickColor('--muted-foreground', FALLBACK_PALETTE.mutedForeground),
    border: pickColor('--border', FALLBACK_PALETTE.border),
    popover: pickColor('--popover', FALLBACK_PALETTE.popover),
    popoverForeground: pickColor('--popover-foreground', FALLBACK_PALETTE.popoverForeground),
    card: pickColor('--card', FALLBACK_PALETTE.card),
    fontFamily: pickFont('--font-sans', FALLBACK_PALETTE.fontFamily),
  };
}

/**
 * Подписывается на переключение темы портала (`data-theme` на `<html>`) и
 * возвращает актуальную палитру вычисленных цветов темы «Инструмент».
 */
export function useEChartsThemePalette(): EChartsThemePalette {
  const [palette, setPalette] = useState<EChartsThemePalette>(() => readThemePalette());

  useEffect(() => {
    setPalette(readThemePalette());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setPalette(readThemePalette());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    return () => observer.disconnect();
  }, []);

  return palette;
}

/** Дополнительные данные элемента ECharts (`params.data` / `params.value`) для сложных серий (`treemap`, `heatmap`). */
export interface EChartsItemEventMeta {
  readonly data?: unknown;
  readonly value?: unknown;
}

interface EChartsCanvasProps {
  option: ECBasicOption;
  /** Интерактивный клик по сектору/столбцу/точке серии (`multiSelect = Ctrl/Cmd`). */
  onItemClick?: (
    dataIndex: number,
    multiSelect: boolean,
    seriesIndex?: number,
    meta?: EChartsItemEventMeta,
  ) => void;
  /** Двойной клик для проваливания в записи (Drill-down). */
  onItemDoubleClick?: (
    dataIndex: number,
    seriesIndex?: number,
    meta?: EChartsItemEventMeta,
  ) => void;
  /** Передача инстанса ECharts родителю для экспорта графика в PNG (`getDataURL`). */
  onInstanceReady?: (instance: ECharts | null) => void;
  /** Полный сброс опций (`notMerge: true`) вместо мягкого `replaceMerge: ['series']`. */
  notMerge?: boolean;
  /** Доступная подпись графика для скринридеров и тестов. */
  ariaLabel: string;
}

/**
 * Тонкая React 19-обёртка над `Apache ECharts 6.1` (`echarts/core`, CanvasRenderer):
 * - автоматически ресайзит канвас через `ResizeObserver` и на `beforeprint`/`afterprint`;
 * - отдаёт ссылку на инстанс для PNG-экспорта (`pixelRatio: 2`);
 * - не показывает браузерных прямоугольных focus-рамок (`outline-none`);
 * - устойчива к jsdom-среде без 2D-контекста canvas и к сбоям загрузки чанка (с повтором).
 */
export function EChartsCanvas({
  option,
  onItemClick,
  onItemDoubleClick,
  onInstanceReady,
  notMerge = false,
  ariaLabel,
}: EChartsCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ECharts | null>(null);
  const optionRef = useRef(option);
  optionRef.current = option;
  const clickHandlerRef = useRef(onItemClick);
  clickHandlerRef.current = onItemClick;
  const dblClickHandlerRef = useRef(onItemDoubleClick);
  dblClickHandlerRef.current = onItemDoubleClick;
  const readyRef = useRef(onInstanceReady);
  readyRef.current = onInstanceReady;
  const [loadError, setLoadError] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  // Инициализация экземпляра ECharts после ленивой загрузки чанка и подписка на ресайз/печать.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    // В jsdom-тестах у HTMLCanvasElement нет 2D-контекста — мягко пропускаем init.
    try {
      if (!document.createElement('canvas').getContext?.('2d')) return;
    } catch {
      return;
    }

    let disposed = false;
    let instance: ECharts | null = null;
    let resizeObserver: ResizeObserver | null = null;
    const handlePrintResize = () => instance?.resize();
    setLoadError(false);

    void loadEcharts()
      .then((echarts) => {
        if (disposed || !containerRef.current) return;
        try {
          instance = echarts.init(containerRef.current, undefined, { renderer: 'canvas' });
        } catch {
          setLoadError(true);
          return;
        }
        chartRef.current = instance;
        readyRef.current?.(instance);

        instance.on('click', (params) => {
          if (typeof params.dataIndex === 'number') {
            const nativeEv = params.event?.event;
            const multiSelect = Boolean(
              nativeEv && 'ctrlKey' in nativeEv && (nativeEv.ctrlKey || nativeEv.metaKey),
            );
            clickHandlerRef.current?.(
              params.dataIndex,
              multiSelect,
              typeof params.seriesIndex === 'number' ? params.seriesIndex : undefined,
              { data: params.data, value: params.value },
            );
          }
        });

        instance.on('dblclick', (params) => {
          if (typeof params.dataIndex === 'number') {
            dblClickHandlerRef.current?.(
              params.dataIndex,
              typeof params.seriesIndex === 'number' ? params.seriesIndex : undefined,
              { data: params.data, value: params.value },
            );
          }
        });

        // Сразу применяем актуальную конфигурацию (она могла обновиться пока грузился чанк).
        instance.setOption(optionRef.current, { notMerge: true });

        resizeObserver =
          typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(() => {
                instance?.resize();
              })
            : null;
        resizeObserver?.observe(containerRef.current);
        window.addEventListener('beforeprint', handlePrintResize);
        window.addEventListener('afterprint', handlePrintResize);
      })
      .catch(() => {
        if (!disposed) setLoadError(true);
      });

    return () => {
      disposed = true;
      window.removeEventListener('beforeprint', handlePrintResize);
      window.removeEventListener('afterprint', handlePrintResize);
      resizeObserver?.disconnect();
      instance?.dispose();
      chartRef.current = null;
      readyRef.current?.(null);
    };
  }, [retryCount]);

  // Плавное обновление конфигурации при изменении данных, темы или активного фильтра.
  useEffect(() => {
    const instance = chartRef.current;
    if (!instance) return;
    instance.dispatchAction({ type: 'downplay' });
    instance.setOption(option, notMerge ? { notMerge: true } : { replaceMerge: ['series'] });
  }, [notMerge, option]);

  if (loadError) {
    return (
      <div
        role="alert"
        aria-label={ariaLabel}
        className="flex h-full min-h-[140px] w-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground"
      >
        <span>{ui.reports.labels.chartLoadError}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setLoadError(false);
            setRetryCount((count) => count + 1);
          }}
        >
          {ui.home.dashboard.retry}
        </Button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={ariaLabel}
      className="h-full w-full min-h-[140px] outline-none select-none [&_canvas]:outline-none"
    />
  );
}
