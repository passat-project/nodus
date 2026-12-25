import {
  useContext,
  type CSSProperties,
  type ReactNode,
  type RefCallback,
  type RefObject,
} from 'react';
import { cn } from '@nodus/ui/lib/utils';

import type { FeedWindowRange } from './feed-window-core.js';
import { feedEnterAnimationClass, getMessageEnterKind } from './feed-enter-motion.js';
import { MobileChatLayout } from './chat-layout.js';
import type { FeedBlock, FeedSeriesMeta } from './feed-window-types.js';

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
   *  нулевой высоте (у хостов на `gap-0` равен 0, отрицательных отступов нет). */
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

/** Стиль распорки: при `gap = 0` только высота без отрицательных отступов;
 *  при `gap > 0` нулевая распорка гасит зазор колонки отрицательным `marginTop`. */
function spacerStyle(height: number, gap: number): CSSProperties {
  if (gap === 0) return { height: `${height}px` };
  return { height: `${height}px`, marginTop: height > 0 ? 0 : -gap };
}

/** Точно та же правка распорки мимо React — проход геометрии уточняет высоту
 *  до отрисовки, без лишнего рендера. */
export function applySpacer(el: HTMLElement | null, height: number, gap: number): void {
  if (!el) return;
  el.style.height = `${height}px`;
  el.style.marginTop = gap === 0 || height > 0 ? '0px' : `${-gap}px`;
}

/**
 * Верхний внутренний отступ блока при `gap-0` колонки: живёт ВНУТРИ border-box
 * блока и потому измеряется `getBoundingClientRect().height` без отрицательных
 * margin — таблица высот совпадает с DOM до субпикселя при любом масштабе.
 */
const SPACING_CLASS = {
  series: 'pt-3',
  'chat-run': 'pt-0.5',
  'feed-run': 'pt-1.5',
} as const;

type BlockSliceItem =
  | { kind: 'single'; block: FeedBlock }
  | { kind: 'series'; series: FeedSeriesMeta; parts: FeedBlock[] };

/**
 * Группировка видимого среза блоков: подряд идущие части одной серии
 * объединяются в общий CSS Grid-контейнер с `subgrid` и ОДНИМ нативным
 * `position: sticky` аватаром. Обычные блоки (дата-чипы, корень треда,
 * тестовые блоки без `series`) остаются одиночными.
 */
function groupVisibleBlocks(slice: readonly FeedBlock[]): BlockSliceItem[] {
  const items: BlockSliceItem[] = [];
  for (const block of slice) {
    if (!block.series) {
      items.push({ kind: 'single', block });
      continue;
    }
    const last = items[items.length - 1];
    if (last && last.kind === 'series' && last.series.key === block.series.key) {
      last.parts.push(block);
    } else {
      items.push({ kind: 'series', series: block.series, parts: [block] });
    }
  }
  return items;
}

/**
 * Невидимый 0px-узел внутри `MessageScrollerContent` на время первичной
 * загрузки (`isLoading`): примитив `@shadcn/react/message-scroller` видит
 * дочерний элемент на маунте, завершает одноразовый `defaultScrollPosition`
 * синхронно в `useLayoutEffect` и не запускает отложенный прыжок «в конец»
 * в `MutationObserver` поверх `UnreadAnchor` / `JumpResponder` после
 * синхронного `flushPassiveEffects` React 19 (#1868).
 */
export function FeedLoadingPlaceholder(): ReactNode {
  return <div aria-hidden="true" data-feed-loading="" />;
}

/**
 * Распорки и блоки окна — вставляется в колонку ленты между сентинелом и
 * меткой просмотров. Распорки рендерятся из состояния окна тем же коммитом,
 * что и блоки: убранные блоки сразу заменяются распоркой, высота прокрутки не
 * проваливается (иначе Chromium обрезает `scrollTop`).
 *
 * Серии одного автора, разрезанные на части (message-run-parts.ts), собираются
 * здесь обратно в один CSS Grid-контейнер с `subgrid`: между частями ритм
 * строк (`pt-0.5`/`pt-1.5`), а липкий аватар ОДИН на всю видимую часть серии
 * (чистый CSS без JS-дирижёра, без швов и миганий).
 */
export function FeedWindowBlocks({
  window,
  blocks,
}: {
  window: FeedWindowView;
  blocks: readonly FeedBlock[];
}): ReactNode {
  const grouped = groupVisibleBlocks(blocks.slice(window.range.start, window.range.end));
  const mobile = useContext(MobileChatLayout);
  return (
    <>
      <div
        ref={window.topSpacerRef}
        data-feed-spacer="top"
        aria-hidden
        style={spacerStyle(window.spacers[0], window.gap)}
      />
      {grouped.map((entry) => {
        if (entry.kind === 'single') {
          const { block } = entry;
          const padClass = block.spacingBefore ? SPACING_CLASS[block.spacingBefore] : undefined;
          return (
            <div
              key={block.key}
              data-feed-block={block.key}
              data-feed-day={block.day}
              ref={window.blockRef(block.key)}
              className={cn('flex min-w-0 flex-col [row-gap:inherit]', padClass)}
            >
              {block.node}
            </div>
          );
        }
        const { series, parts } = entry;
        // Если первая видимая часть серии открывает её с межсерийным отступом
        // `pt-3`, ограничиваем верхний ход sticky-аватара тем же отступом (`mt-3`),
        // чтобы аватар не выезжал выше первого пузыря серии.
        const firstSpacing = parts[0]?.spacingBefore;
        const avatarTopOffset = firstSpacing === 'series' ? 'mt-3' : undefined;
        // Аватарка анимируется вместе с пузырём ТОЛЬКО при появлении новой одиночной
        // серии (#1525): при 2-м и далее сообщении серии аватар уже на экране и
        // держит нижнюю линию последнего пузыря без повторного мигания.
        const isFreshSingleSeries = parts.length === 1 && (parts[0]?.messageIds?.length ?? 0) === 1;
        const avatarEnterClass = isFreshSingleSeries
          ? feedEnterAnimationClass(getMessageEnterKind(series.key))
          : null;
        return (
          <div
            key={`series:${series.key}`}
            data-slot="message-run-group"
            data-feed-series={series.key}
            className={cn(
              'grid min-w-0 gap-x-2',
              series.atEnd
                ? mobile
                  ? 'grid-cols-1'
                  : 'grid-cols-[minmax(0,1fr)_2rem]'
                : 'grid-cols-[2rem_minmax(0,1fr)]',
            )}
          >
            {parts.map((block, partIndex) => {
              const padClass = block.spacingBefore ? SPACING_CLASS[block.spacingBefore] : undefined;
              return (
                <div
                  key={block.key}
                  data-feed-block={block.key}
                  data-feed-day={block.day}
                  data-feed-part={partIndex}
                  data-feed-spacing={block.spacingBefore}
                  ref={window.blockRef(block.key)}
                  className={cn('col-span-full grid min-w-0 grid-cols-subgrid', padClass)}
                  style={{ gridRow: partIndex + 1 }}
                >
                  {block.node}
                </div>
              );
            })}
            {/* Аватар стоит ПОСЛЕ частей в DOM, поэтому в stacking order он
                поверх пустой колонки `subgrid` — клик по аватару всегда открывает
                карточку сотрудника. `sticky bottom-2 self-end` работает нативно на
                всю высоту объединённой группы частей без JS. */}
            {(!mobile || !series.atEnd) && (
              <div
                data-slot="message-run-avatar"
                data-avatar-entering={avatarEnterClass ? 'true' : undefined}
                className={cn('sticky bottom-2 z-[1] self-end', avatarTopOffset, avatarEnterClass)}
                style={{
                  gridColumn: series.atEnd ? 2 : 1,
                  gridRow: `1 / ${parts.length + 1}`,
                }}
              >
                {series.renderAvatar()}
              </div>
            )}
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
