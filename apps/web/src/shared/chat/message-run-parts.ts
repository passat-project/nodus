import type { MessageRun } from './message-groups.js';

/**
 * Части длинной серии — блоки окна ленты (#1134).
 *
 * Серия рвётся только по автору или дню (message-groups.ts), а окно не режет
 * внутри блока: лента, где пишет один автор (бот, интеграция, канал
 * анонсов), — один блок на всю историю, и после догрузки в DOM стояли все
 * её строки. Длинная серия режется на части ограниченной высоты: окно держит
 * у экрана несколько частей, а не серию целиком.
 *
 * Канон серии не меняется: имя — у первого пузыря серии, хвостик — у
 * последнего (флаги head/tail); подряд идущие смонтированные части одной серии
 * `FeedWindowBlocks` объединяет в общий CSS Grid (`subgrid`) с ОДНИМ нативным
 * `sticky`-аватаром на всю видимую серию.
 *
 * Режем от начала серии полными частями, остаток достаётся последней —
 * от MIN до MAX + MIN − 1 строк. Остаток короче MIN не отрезается, чтобы не
 * плодить крошечные хвостовые блоки при росте серии. Поэтому сообщение,
 * пришедшее в конец серии, меняет только последнюю часть — ключи и высоты
 * остальных стабильны; последняя часть держит ключ (id своего первого
 * сообщения), пока не дорастёт до MAX + MIN и не отрежет новую.
 */

export const MAX_RUN_PART_ROWS = 32;
export const MIN_RUN_PART_ROWS = 8;

/** Часть серии: та же серия (автор, mine), её отрезок и место в ней. */
export interface RunPart extends MessageRun {
  /** Часть открывает серию: первый пузырь несёт имя автора. */
  head: boolean;
  /** Часть закрывает серию: последний пузырь несёт хвостик. */
  tail: boolean;
}

export function splitRun(run: MessageRun): RunPart[] {
  const { items } = run;
  const parts: RunPart[] = [];
  for (let start = 0; start < items.length;) {
    const rest = items.length - start;
    const full = rest >= MAX_RUN_PART_ROWS + MIN_RUN_PART_ROWS;
    const end = full ? start + MAX_RUN_PART_ROWS : items.length;
    parts.push({
      authorId: run.authorId,
      mine: run.mine,
      first: items[start]!,
      last: items[end - 1]!,
      items: items.slice(start, end),
      head: start === 0,
      tail: end === items.length,
    });
    start = end;
  }
  return parts;
}
