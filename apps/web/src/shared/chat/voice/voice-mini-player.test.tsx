// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { useJumpStore } from '../jump-store.js';
import {
  resetVoiceAudioForTests,
  useVoicePlayerStore,
  type VoiceTrack,
} from './voice-player-store.js';
import { VoiceMessengerExitGuard, VoiceMiniPlayer } from './voice-mini-player.js';

/** Модульные тесты глобального мини-плеера `VoiceMiniPlayer` (#1172). */

const TRACK: VoiceTrack = {
  attachmentId: 'att-mini-1',
  messageId: 'msg-mini-1',
  conversationId: 'conv-mini-1',
  threadRootId: null,
  url: 'blob:mini-1',
  durationMs: 12_000,
  authorName: 'Иван Петров',
  waveform: [10, 50, 80],
};

describe('VoiceMiniPlayer', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    resetVoiceAudioForTests();
    useVoicePlayerStore.getState().stop();
  });

  afterEach(() => {
    cleanup();
  });

  it('скрыт без активного трека и показывает автора, Play/Pause, скорость, перемотку, прыжок и закрытие', () => {
    const onJumpOutside = vi.fn();
    const { container, rerender } = render(<VoiceMiniPlayer onJumpOutside={onJumpOutside} />);
    expect(container.firstChild).toBeNull();

    useVoicePlayerStore.setState({
      active: TRACK,
      queue: [
        TRACK,
        {
          ...TRACK,
          attachmentId: 'att-mini-2',
          messageId: 'msg-mini-2',
          authorName: 'Мария Сидорова',
        },
      ],
      playing: true,
      loading: false,
      currentTimeMs: 3_000,
      durationMs: 12_000,
      playbackRate: 1,
    });
    rerender(<VoiceMiniPlayer onJumpOutside={onJumpOutside} />);

    expect(screen.getByText('Иван Петров')).toBeTruthy();
    const playerRegion = screen.getByRole('region', { name: ui.chat.voiceMiniPlayerLabel });
    expect(playerRegion.className).toContain('absolute');
    expect(playerRegion.className).toContain('top-full');

    // Пауза по клику
    const toggleSpy = vi.spyOn(useVoicePlayerStore.getState(), 'toggle');
    const pauseBtn = screen.getByRole('button', { name: ui.chat.voicePause });
    // Значок паузы — PauseGlyph (целочисленный viewBox 16), не lucide 24 (#1558 п.7).
    expect(pauseBtn.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16');
    fireEvent.click(pauseBtn);
    expect(toggleSpy).toHaveBeenCalledWith(TRACK);

    // Смена скорости 1× → 1.5×
    fireEvent.click(screen.getByRole('button', { name: /Скорость/i }));
    expect(useVoicePlayerStore.getState().playbackRate).toBe(1.5);

    // Переход к исходному сообщению (вне ChatHostProvider вызывает onJumpOutside + jump-store)
    const jumpSpy = vi.spyOn(useJumpStore.getState(), 'request');
    fireEvent.click(screen.getByTitle(ui.chat.voiceMiniPlayerJump));
    expect(onJumpOutside).toHaveBeenCalledWith('conv-mini-1', 'msg-mini-1', null);
    expect(jumpSpy).toHaveBeenCalledWith('conv-mini-1', 'msg-mini-1', null);

    // Перемотка по нижней полосе прогресса
    const seekSpy = vi.spyOn(useVoicePlayerStore.getState(), 'seek');
    const bar = screen.getByRole('presentation');
    vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 200,
      bottom: 4,
      width: 200,
      height: 4,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.click(bar, { clientX: 100 });
    expect(seekSpy).toHaveBeenCalledWith('att-mini-1', 6_000);

    // Кнопка «Предыдущее» на первом треке отключена, «Следующее» переключает на второй трек.
    const prevBtn = screen.getByRole('button', { name: ui.chat.voiceMiniPlayerPrev });
    const nextBtn = screen.getByRole('button', { name: ui.chat.voiceMiniPlayerNext });
    expect((prevBtn as HTMLButtonElement).disabled).toBe(true);
    const nextSpy = vi.spyOn(useVoicePlayerStore.getState(), 'playNext');
    fireEvent.click(nextBtn);
    expect(nextSpy).toHaveBeenCalledTimes(1);
    nextSpy.mockRestore();

    // Закрытие мини-плеера
    fireEvent.click(screen.getByRole('button', { name: ui.chat.voiceMiniPlayerClose }));
    expect(useVoicePlayerStore.getState().active).toBeNull();
  });

  it('VoiceMessengerExitGuard автоматически ставит воспроизведение на паузу при выходе из мессенджера', () => {
    useVoicePlayerStore.setState({
      active: TRACK,
      playing: true,
      loading: false,
      currentTimeMs: 4_000,
      durationMs: 12_000,
      playbackRate: 1,
    });
    const { unmount } = render(<VoiceMessengerExitGuard />);
    unmount();
    expect(useVoicePlayerStore.getState().playing).toBe(false);
    expect(useVoicePlayerStore.getState().active).toEqual(TRACK);
  });
});
