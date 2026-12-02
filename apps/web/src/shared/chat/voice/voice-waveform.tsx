import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { fallbackWaveform, formatVoiceDuration, resampleWaveform } from './voice-format.js';

/** Геометрия одного штриха в SVG-координатах (плотная сетка как в Telegram). */
const SVG_HEIGHT = 24;
const BAR_WIDTH = 2.2;
const BAR_GAP = 1.6;
const BAR_STEP = BAR_WIDTH + BAR_GAP;
const MIN_AUTO_BARS = 40;
const MAX_AUTO_BARS = 220;

/**
 * Интерактивная звуковая волна-скруббер голосового сообщения (#1172):
 * - рендерится одним `<svg>` внутри `React.memo` — ноль flex-пересчётов 60+ DOM-узлов,
 *   ноль субпиксельного дрожания при отправке сообщений и 100% заполнение ширины пузыря;
 * - точное пиксельное окрашивание пройденной части через `<clipPath>`;
 * - в широком черновике композера (`autoFit=true`) подбирает плотность под ширину;
 * - клик, перетаскивание (pointer capture) и клавиатура (←/→ ±5 с, Home/End, Space).
 */
export const VoiceWaveform = memo(function VoiceWaveform({
  peaks,
  progress,
  durationMs,
  onSeek,
  onTogglePlay,
  surface = 'incoming',
  barsCount = 64,
  autoFit = false,
  heightClass = 'h-7',
  disabled = false,
}: {
  peaks: readonly number[] | null | undefined;
  /** Доля воспроизведения 0..1. */
  progress: number;
  durationMs: number;
  onSeek: (fraction: number) => void;
  onTogglePlay?: () => void;
  /** Поверхность рендера: свой залитый пузырь, чужой пузырь или черновик в композере. */
  surface?: 'outgoing' | 'incoming' | 'draft';
  barsCount?: number;
  /** Подстраивать число штрихов под ширину контейнера (для широкого черновика). */
  autoFit?: boolean;
  heightClass?: string;
  disabled?: boolean;
}) {
  const clipId = useId();
  const trackRef = useRef<HTMLDivElement>(null);
  const [draggingFraction, setDraggingFraction] = useState<number | null>(null);
  const [measuredBars, setMeasuredBars] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!autoFit) return;
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = (width: number): void => {
      if (width <= 0) return;
      const count = Math.max(
        MIN_AUTO_BARS,
        Math.min(MAX_AUTO_BARS, Math.floor((width + BAR_GAP) / BAR_STEP)),
      );
      setMeasuredBars((prev) => (prev === count ? prev : count));
    };
    update(el.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? el.clientWidth;
      update(width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [autoFit]);

  const effectiveBars = autoFit && measuredBars !== null ? measuredBars : barsCount;

  const bars = useMemo(() => {
    if (peaks && peaks.length > 0) return resampleWaveform(peaks, effectiveBars);
    return fallbackWaveform(effectiveBars);
  }, [peaks, effectiveBars]);

  const effectiveProgress = Math.max(0, Math.min(1, draggingFraction ?? progress));
  const viewWidth = Math.max(BAR_WIDTH, bars.length * BAR_STEP - BAR_GAP);

  const rects = useMemo(
    () =>
      bars.map((peak, index) => {
        const pct = Math.max(14, Math.min(100, peak));
        const h = Math.max(3, (pct / 100) * SVG_HEIGHT);
        return {
          x: index * BAR_STEP,
          y: (SVG_HEIGHT - h) / 2,
          h,
        };
      }),
    [bars],
  );

  function fractionFromClientX(clientX: number): number {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>): void {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const next = fractionFromClientX(event.clientX);
    setDraggingFraction(next);
    onSeek(next);
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>): void {
    if (draggingFraction === null || disabled) return;
    const next = fractionFromClientX(event.clientX);
    setDraggingFraction(next);
    onSeek(next);
  }

  function handlePointerUp(event: React.PointerEvent<HTMLDivElement>): void {
    if (draggingFraction === null) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDraggingFraction(null);
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (disabled) return;
    const step = durationMs > 0 ? Math.min(1, 5_000 / durationMs) : 0.1;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      onSeek(Math.min(1, effectiveProgress + step));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onSeek(Math.max(0, effectiveProgress - step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      onSeek(1);
    } else if (event.key === ' ' && onTogglePlay) {
      event.preventDefault();
      onTogglePlay();
    }
  }

  const playedColor = surface === 'outgoing' ? 'text-bubble-out-accent' : 'text-info';
  const unplayedColor =
    surface === 'outgoing'
      ? 'text-bubble-out-accent/30'
      : surface === 'draft'
        ? 'text-muted-foreground/30'
        : 'text-foreground/20';

  const currentMs = Math.round(effectiveProgress * Math.max(durationMs, 0));
  const valueText = `${formatVoiceDuration(currentMs)} / ${formatVoiceDuration(durationMs)}`;

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ui.chat.voiceScrubber}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(durationMs / 1000))}
      aria-valuenow={Math.round(currentMs / 1000)}
      aria-valuetext={valueText}
      aria-disabled={disabled || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={cn(
        'relative flex w-full min-w-0 select-none items-center rounded-md py-1 outline-none',
        'focus-visible:ring-1 focus-visible:ring-ring',
        disabled ? 'cursor-default opacity-60' : 'cursor-pointer',
        heightClass,
      )}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${viewWidth} ${SVG_HEIGHT}`}
        preserveAspectRatio="none"
        className="block h-full w-full overflow-visible"
      >
        <defs>
          <clipPath id={clipId}>
            <rect x={0} y={0} width={viewWidth * effectiveProgress} height={SVG_HEIGHT} />
          </clipPath>
        </defs>
        <g className={unplayedColor} fill="currentColor">
          {rects.map((bar, index) => (
            <rect
              key={index}
              x={bar.x}
              y={bar.y}
              width={BAR_WIDTH}
              height={bar.h}
              rx={BAR_WIDTH / 2}
            />
          ))}
        </g>
        {effectiveProgress > 0 ? (
          <g className={playedColor} fill="currentColor" clipPath={`url(#${clipId})`}>
            {rects.map((bar, index) => (
              <rect
                key={index}
                x={bar.x}
                y={bar.y}
                width={BAR_WIDTH}
                height={bar.h}
                rx={BAR_WIDTH / 2}
              />
            ))}
          </g>
        ) : null}
      </svg>
    </div>
  );
});
