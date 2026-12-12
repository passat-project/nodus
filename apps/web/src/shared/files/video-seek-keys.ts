import type { KeyboardEvent } from 'react';

/** Шаг перемотки стрелками в «Кинозале» вне чата — как в видеосервисах, #1005. */
export const VIDEO_SEEK_STEP_SECONDS = 5;

/** Шаг перемотки клавишами J / L — мировой стандарт YouTube и Telegram (#1465). */
export const VIDEO_JL_SEEK_STEP_SECONDS = 10;

/**
 * Сдвигает позицию `<video>` на заданное число секунд с клампом в `[0, duration]`.
 * Пока длительность неизвестна (`NaN` / `Infinity`), ничего не делает и возвращает `false`.
 */
export function seekVideoByDelta(player: HTMLVideoElement, deltaSeconds: number): boolean {
  if (!Number.isFinite(player.duration)) return false;
  player.currentTime = Math.min(Math.max(0, player.currentTime + deltaSeconds), player.duration);
  return true;
}

/**
 * `←` / `→` — ±5 секунд на элементе `<video>` в отдельном «Кинозале» вне чата
 * (#1005). В сквозной галерее чата стрелки отданы листанию медиа, а перемотка
 * работает по `J` / `L` (`seekVideoByJLKey`).
 */
export function seekVideoByKey(player: HTMLVideoElement, key: string): boolean {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return false;
  const delta = key === 'ArrowRight' ? VIDEO_SEEK_STEP_SECONDS : -VIDEO_SEEK_STEP_SECONDS;
  return seekVideoByDelta(player, delta);
}

/**
 * `J` / `L` (`event.code`: `KeyJ` / `KeyL`) — ±10 секунд независимо от раскладки
 * клавиатуры (работает и на русской `О` / `Д`, #1465).
 */
export function seekVideoByJLKey(player: HTMLVideoElement, code: string): boolean {
  if (code !== 'KeyJ' && code !== 'KeyL') return false;
  const delta = code === 'KeyL' ? VIDEO_JL_SEEK_STEP_SECONDS : -VIDEO_JL_SEEK_STEP_SECONDS;
  return seekVideoByDelta(player, delta);
}

/** Обработчик перемотки на элементе `<video>` в «Кинозале» (стрелки ±5 с и J/L ±10 с). */
export function handleVideoSeekKey(event: KeyboardEvent<HTMLVideoElement>): void {
  if (
    seekVideoByKey(event.currentTarget, event.key) ||
    seekVideoByJLKey(event.currentTarget, event.code)
  ) {
    event.preventDefault();
  }
}
