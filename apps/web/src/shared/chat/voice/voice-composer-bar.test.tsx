// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoiceDraftBanner, VoiceRecordingRow } from './voice-composer-bar.js';
import { VoiceHoldHints } from './voice-hold-hints.js';
import { VoiceMiniPlayer } from './voice-mini-player.js';
import { useVoicePlayerStore } from './voice-player-store.js';

describe('VoiceRecordingRow & VoiceDraftBanner (#1172)', () => {
  afterEach(() => {
    cleanup();
  });
  it('VoiceRecordingRow показывает таймер и вызывает pause / discard / send', () => {
    const onPause = vi.fn();
    const onDiscard = vi.fn();
    const onSend = vi.fn();

    render(
      <VoiceRecordingRow
        durationMs={12_400}
        liveLevels={[20, 60, 85]}
        onPause={onPause}
        onDiscard={onDiscard}
        onSend={onSend}
      />,
    );

    expect(screen.getByText('0:12')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Поставить запись на паузу' }));
    expect(onPause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('в режиме удержания (#1301) прячет кнопки и показывает подсказки свайпов', () => {
    const { rerender } = render(<VoiceHoldHints cancelArmed lockArmed={false} />);
    expect(screen.getByText('Отпустите — отменить')).toBeTruthy();
    expect(screen.getByText('Отмена')).toBeTruthy();
    expect(screen.getByText('Замок')).toBeTruthy();

    rerender(<VoiceHoldHints cancelArmed={false} lockArmed />);
    expect(screen.getByText('Отпустите — отправить')).toBeTruthy();

    render(
      <VoiceRecordingRow
        durationMs={3_200}
        liveLevels={[20, 60, 85]}
        hold={{ cancelArmed: true, lockArmed: false }}
        onPause={vi.fn()}
        onDiscard={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByText('0:03')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Поставить запись на паузу' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Отправить голосовое' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Удалить запись' })).toBeNull();
  });

  it('VoiceDraftBanner показывает волну черновика, дозапись и удаление', () => {
    const onResume = vi.fn();
    const onDiscard = vi.fn();

    render(
      <VoiceDraftBanner
        draft={{
          blob: new Blob(['x'], { type: 'audio/webm' }),
          objectUrl: 'blob:voice-draft',
          mime: 'audio/webm',
          ext: 'webm',
          durationMs: 18_000,
          waveform: [15, 50, 80, 40],
        }}
        onResume={onResume}
        onDiscard={onDiscard}
      />,
    );

    expect(screen.getByText('0:18')).toBeTruthy();
    const slider = screen.getByRole('slider', { name: 'Позиция воспроизведения' });
    expect(slider).toBeTruthy();

    // Локальное предпрослушивание черновика: play → pause, скруббинг по клавишам.
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Прослушать запись' }));
    expect(playSpy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить запись' }));
    expect(onResume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    playSpy.mockRestore();
    pauseSpy.mockRestore();
  });

  it('VoiceMiniPlayer отображает активный трек, переключает скорость и закрывается', () => {
    useVoicePlayerStore.setState({
      active: {
        messageId: 'm-1',
        attachmentId: 'a-1',
        conversationId: 'c-1',
        threadRootId: null,
        authorName: 'Иван Петров',
        url: '/api/v1/files/f1/content',
        durationMs: 42_000,
        waveform: [20, 60],
      },
      playing: true,
      loading: false,
      currentTimeMs: 10_000,
      durationMs: 42_000,
      playbackRate: 1,
    });

    render(<VoiceMiniPlayer />);
    expect(screen.getByText('Иван Петров')).toBeTruthy();
    expect(screen.getByText('0:10 / 0:42')).toBeTruthy();

    const speed = screen.getByRole('button', { name: /Скорость воспроизведения/ });
    fireEvent.click(speed);
    expect(useVoicePlayerStore.getState().playbackRate).toBe(1.5);

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть плеер' }));
    expect(useVoicePlayerStore.getState().active).toBeNull();
  });
});
