/** Потолок одной записи таймера (забытый на ночь таймер не пишет сутки+). */
export const TIMER_CAP_MINUTES = 1440;

/** Идущая запись таймера (ещё не остановлена). */
export function isRunningTimer(entry: { method: string; endedAt: Date | null }): boolean {
  return entry.method === 'timer' && entry.endedAt === null;
}

/** Секунды текущего рабочего сегмента (#1049): floor разницы моментов. */
export function segmentSeconds(startedAt: Date, now: Date): number {
  return Math.floor((now.getTime() - startedAt.getTime()) / 1000);
}

/** Полное учтённое время открытого таймера на момент now (#1049): накопленное
 *  прошлых сегментов + текущий сегмент; на паузе сегмент не тикает. */
export function elapsedSecondsOf(
  entry: { startedAt: Date; pausedAt: Date | null; accumulatedSeconds: number },
  now: Date,
): number {
  if (entry.pausedAt) return entry.accumulatedSeconds;
  return entry.accumulatedSeconds + segmentSeconds(entry.startedAt, now);
}

/** Минуты закрываемой записи таймера (#1049): честное округление полных
 *  секунд, потолок суток. */
export function timerMinutesOf(
  entry: { startedAt: Date; pausedAt: Date | null; accumulatedSeconds: number },
  now: Date,
): number {
  return Math.min(TIMER_CAP_MINUTES, Math.round(elapsedSecondsOf(entry, now) / 60));
}
