import type { CSSProperties, RefCallback, RefObject } from 'react';

import type { FeedWindowRange } from './feed-window-core.js';
import type { FeedBlock } from './feed-window-types.js';

/**
 * Состояние окна: список, диапазон и распорки этого диапазона — одно целое
 * (окно ленты, #1134).
 */
export interface WindowState {
  keys: readonly string[];
  range: FeedWindowRange;
  /** Распорки на момент коммита (px): `[верхняя, нижняя]` по последней
   *  таблице высот. Проход геометрии уточняет их в DOM, состояние не трогает. */
  spacers: [number, number];
  /** Зазор колонки (px), которым построены распорки, — для их отступа при
   *  нулевой высоте. */
  gap: number;
}

/** Часть хука окна, нужная отрисовке (use-feed-window.tsx возвращает её же). */
export interface FeedWindowView {
  range: FeedWindowRange;
  /** Распорки окна из коммита: `[верхняя, нижняя]` (px). */
  spacers: [number, number];
  /** Зазор колонки (px) — последний замер. */
  gap: number;
  blockRef: (key: string) => RefCallback<HTMLDivElement>;
  topSpacerRef: RefObject<HTMLDivElement | null>;
  bottomSpacerRef: RefObject<HTMLDivElement | null>;
}

/** Стиль распорки: нулевая стоит с отрицательным отступом (не добавляет зазор). */
function spacerStyle(height: number, gap: number): CSSProperties {
  return { height: `${height}px`, marginTop: height > 0 ? 0 : -gap };
}

/** Точно та же правка распорки мимо React — проход геометрии уточняет высоту
 *  до отрисовки, без лишнего рендера. */
export function applySpacer(el: HTMLElement | null, height: number, gap: number): void {
  if (!el) return;
  el.style.height = `${height}px`;
  el.style.marginTop = height > 0 ? '0px' : `${-gap}px`;
}

/**
 * Отрицательный отступ части разрезанной серии: внешний зазор колонки между
 * блоками (gap-3 = .75rem) сжимается до ритма строк внутри серии. Отступ
 * измеряется вместе с блоком (feed-window-geometry.ts), поэтому виртуальная
 * таблица остаётся точной, а визуально части читаются одной непрерывной серией.
 */
const RUN_JOIN_MARGIN = {
  'chat-run': 'calc(-0.75rem + 0.125rem)',
  'feed-run': 'calc(-0.75rem + 0.375rem)',
} as const;

/**
 * Распорки и блоки окна — вставляется в колонку ленты между сентинелом и
 * меткой просмотров. Обёртка блока НАСЛЕДУЕТ зазор колонки (`row-gap:
 * inherit`): дата-чип и серия внутри блока разнесены тем же зазором, что и
 * блоки между собой. Распорки рендерятся из состояния окна — тем же коммитом,
 * что и блоки: убранные блоки сразу заменяются распоркой, высота прокрутки не
 * проваливается (иначе Chromium обрезает `scrollTop`).
 */
export function FeedWindowBlocks({
  window,
  blocks,
}: {
  window: FeedWindowView;
  blocks: readonly FeedBlock[];
}) {
  return (
    <>
      <div
        ref={window.topSpacerRef}
        data-feed-spacer="top"
        aria-hidden
        style={spacerStyle(window.spacers[0], window.gap)}
      />
      {blocks.slice(window.range.start, window.range.end).map((block, offset) => {
        const index = window.range.start + offset;
        const spacing = index === 0 ? 'series' : (block.spacingBefore ?? 'series');
        const joinMargin =
          spacing === 'chat-run' || spacing === 'feed-run' ? RUN_JOIN_MARGIN[spacing] : undefined;
        return (
          <div
            key={block.key}
            data-feed-block={block.key}
            data-feed-day={block.day}
            data-feed-series={block.seriesKey}
            data-feed-part={block.seriesPart}
            data-feed-spacing={spacing}
            ref={window.blockRef(block.key)}
            className="flex min-w-0 flex-col [row-gap:inherit]"
            style={joinMargin ? { marginTop: joinMargin } : undefined}
          >
            {block.node}
          </div>
        );
      })}
      <div
        ref={window.bottomSpacerRef}
        data-feed-spacer="bottom"
        aria-hidden
        style={spacerStyle(window.spacers[1], window.gap)}
      />
    </>
  );
}
