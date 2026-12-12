import { describe, expect, it, vi } from 'vitest';
import type { KeyboardEvent } from 'react';

import {
  handleVideoSeekKey,
  seekVideoByJLKey,
  VIDEO_JL_SEEK_STEP_SECONDS,
  VIDEO_SEEK_STEP_SECONDS,
} from './video-seek-keys.js';

/**
 * #1005 + #1465: нативный шаг стрелок Chromium — 1% длительности; наш хост
 * даёт привычные ±5 секунд стрелками и ±10 секунд клавишами J/L (по event.code,
 * независимо от раскладки клавиатуры) и клампит по границам ролика.
 */
function key(
  currentTime: number,
  duration: number,
  keyName: string,
  code = '',
): { event: KeyboardEvent<HTMLVideoElement>; preventDefault: ReturnType<typeof vi.fn> } {
  const player = { currentTime, duration } as HTMLVideoElement;
  const preventDefault = vi.fn();
  return {
    event: {
      key: keyName,
      code,
      currentTarget: player,
      preventDefault,
    } as unknown as KeyboardEvent<HTMLVideoElement>,
    preventDefault,
  };
}

describe('handleVideoSeekKey — стрелки плеера ±5 секунд', () => {
  it('вправо — +5 с', () => {
    const { event, preventDefault } = key(10, 60, 'ArrowRight');
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(10 + VIDEO_SEEK_STEP_SECONDS);
    expect(preventDefault).toHaveBeenCalled();
  });

  it('влево — −5 с с клампом на ноль', () => {
    const { event } = key(2, 60, 'ArrowLeft');
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(0);
  });

  it('вправо клампится временем ролика', () => {
    const { event } = key(58, 60, 'ArrowRight');
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(60);
  });

  it('другие клавиши не перехватываются', () => {
    const { event, preventDefault } = key(10, 60, 'Space');
    const before = event.currentTarget.currentTime;
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(before);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('пока длительность неизвестна — нативному поведению не мешаем', () => {
    const { event, preventDefault } = key(0, Number.NaN, 'ArrowRight');
    handleVideoSeekKey(event);
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('клавиша L (KeyL, включая русскую раскладку Д) — +10 с с клампом', () => {
    const { event, preventDefault } = key(15, 60, 'д', 'KeyL');
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(15 + VIDEO_JL_SEEK_STEP_SECONDS);
    expect(preventDefault).toHaveBeenCalled();

    const nearEnd = { currentTime: 55, duration: 60 } as HTMLVideoElement;
    expect(seekVideoByJLKey(nearEnd, 'KeyL')).toBe(true);
    expect(nearEnd.currentTime).toBe(60);
  });

  it('клавиша J (KeyJ, включая русскую раскладку О) — −10 с с клампом на ноль', () => {
    const { event, preventDefault } = key(6, 60, 'о', 'KeyJ');
    handleVideoSeekKey(event);
    expect(event.currentTarget.currentTime).toBe(0);
    expect(preventDefault).toHaveBeenCalled();

    const middle = { currentTime: 25, duration: 60 } as HTMLVideoElement;
    expect(seekVideoByJLKey(middle, 'KeyJ')).toBe(true);
    expect(middle.currentTime).toBe(15);
  });
});
