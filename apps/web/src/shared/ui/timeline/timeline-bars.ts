import { dayIndexOf, type Timeline } from './timeline-scale.js';

/** Полоса на шкале: индексы дней внутри окна, включительно. */
export interface TimelineBar {
  startIndex: number;
  endIndex: number;
  /** Период начался до окна / продолжается после него — край без скругления. */
  clippedStart: boolean;
  clippedEnd: boolean;
  /** Без даты окончания: полоса тянется до сегодня и дальше «открыта». */
  openEnded: boolean;
}

/**
 * Часть периода, попавшая в окно шкалы; `null` — период окна не задевает.
 * Открытый период (болезнь или бессрочная выдача ресурса) рисуется до
 * сегодняшнего дня (или до правого края, если `extendOpenToWindowEnd = true`);
 * если сегодня раньше начала — один день начала.
 */
export function clipBar(
  period: { startDate: string; endDate: string | null },
  timeline: Timeline,
  today: string,
  options?: { extendOpenToWindowEnd?: boolean },
): TimelineBar | null {
  const openEnded = period.endDate === null;
  const openEndAnchor = options?.extendOpenToWindowEnd
    ? timeline.to > period.startDate
      ? timeline.to
      : period.startDate
    : today > period.startDate
      ? today
      : period.startDate;
  const end = period.endDate ?? openEndAnchor;
  const start = dayIndexOf(timeline, period.startDate);
  const finish = dayIndexOf(timeline, end);
  const last = timeline.dayCount - 1;
  if (finish < 0 || start > last) return null;
  return {
    startIndex: Math.max(0, start),
    endIndex: Math.min(last, finish),
    clippedStart: start < 0,
    // Открытый период за правым краем окна тоже «уходит дальше».
    clippedEnd:
      finish > last || (openEnded && !options?.extendOpenToWindowEnd && today > timeline.to),
    openEnded,
  };
}

/**
 * Раскладка пересекающихся полос одной строки по дорожкам: жадно по началу —
 * полоса занимает первую дорожку, где предыдущая уже закончилась.
 * Возвращает номер дорожки для каждой полосы (в порядке входа) и число дорожек.
 */
export function assignLanes(bars: readonly Pick<TimelineBar, 'startIndex' | 'endIndex'>[]): {
  lanes: number[];
  laneCount: number;
} {
  const order = bars
    .map((bar, index) => ({ bar, index }))
    .sort(
      (a, b) =>
        a.bar.startIndex - b.bar.startIndex || a.bar.endIndex - b.bar.endIndex || a.index - b.index,
    );
  const laneEnds: number[] = [];
  const lanes = new Array<number>(bars.length).fill(0);
  for (const { bar, index } of order) {
    let lane = laneEnds.findIndex((end) => end < bar.startIndex);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(bar.endIndex);
    } else {
      laneEnds[lane] = bar.endIndex;
    }
    lanes[index] = lane;
  }
  return { lanes, laneCount: Math.max(1, laneEnds.length) };
}
