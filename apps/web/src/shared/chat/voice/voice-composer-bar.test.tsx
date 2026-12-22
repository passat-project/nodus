// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { VoiceHoldBar } from './voice-hold-bar.js';
import { VoiceDraftBar, VoiceLiveBar } from './voice-composer-bar.js';
import { VoiceMiniPlayer } from './voice-mini-player.js';
import { useVoicePlayerStore } from './voice-player-store.js';

const DRAFT = {
  blob: new Blob(['x'], { type: 'audio/webm' }),
  objectUrl: 'blob:voice-draft',
  mime: 'audio/webm',
  ext: 'webm',
  durationMs: 18_000,
  waveform: [15, 50, 80, 40],
};

describe('Голосовая строка композера (#1172/#1301)', () => {
  afterEach(() => {
    cleanup();
  });

  it('VoiceHoldBar одной строкой показывает таймер, слайдер отмены и чип замка', () => {
    const { rerender } = render(
      <VoiceHoldBar
        durationMs={12_400}
        hold={{ phase: 'holding', cancelArmed: false, lockArmed: false, leftPx: 0, upPx: 0 }}
      />,
    );

    expect(screen.getByText('0:12')).toBeTruthy();
    expect(screen.getByText('Влево для отмены')).toBeTruthy();
    expect(screen.getByText('Замок')).toBeTruthy();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    const initialTransform = screen.getByText('Влево для отмены').style.transform;
    expect(initialTransform).toContain('translateX(-0px)');

    // Слайдер визуально следует за сдвигом пальца влево.
    rerender(
      <VoiceHoldBar
        durationMs={12_400}
        hold={{ phase: 'holding', cancelArmed: false, lockArmed: false, leftPx: 48, upPx: 0 }}
      />,
    );
    expect(screen.getByText('Влево для отмены').style.transform).not.toBe(initialTransform);

    // Порог отмены: подсказка меняется на «Отпустите — отменить».
    rerender(
      <VoiceHoldBar
        durationMs={12_400}
        hold={{ phase: 'holding', cancelArmed: true, lockArmed: false, leftPx: 100, upPx: 0 }}
      />,
    );
    expect(screen.getByText('Отпустите — отменить')).toBeTruthy();
    expect(screen.queryByText('Влево для отмены')).toBeNull();
  });

  it('VoiceHoldBar подтягивает чип замка при свайпе вверх', () => {
    const { rerender } = render(
      <VoiceHoldBar
        durationMs={2_000}
        hold={{ phase: 'holding', cancelArmed: false, lockArmed: false, leftPx: 0, upPx: 0 }}
      />,
    );
    const initialTransform = screen.getByText('Замок').style.transform;
    expect(initialTransform).toContain('translateY(0px)');

    rerender(
      <VoiceHoldBar
        durationMs={2_000}
        hold={{ phase: 'holding', cancelArmed: false, lockArmed: false, leftPx: 0, upPx: 32 }}
      />,
    );
    expect(screen.getByText('Замок').style.transform).not.toBe(initialTransform);
  });

  it('VoiceLiveBar показывает таймер и вызывает pause / discard / send', () => {
    const onPause = vi.fn();
    const onDiscard = vi.fn();
    const onSend = vi.fn();

    render(
      <VoiceLiveBar
        durationMs={12_400}
        liveLevels={[20, 60, 85]}
        onPause={onPause}
        onDiscard={onDiscard}
        onSend={onSend}
      />,
    );

    expect(screen.getByText('0:12')).toBeTruthy();
    const pauseRecord = screen.getByRole('button', { name: 'Поставить запись на паузу' });
    // Значок паузы — PauseGlyph (целочисленный viewBox 16), не lucide 24 (#1558 п.7).
    expect(pauseRecord.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 16 16');
    fireEvent.click(pauseRecord);
    expect(onPause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }));
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('VoiceLiveBar блокирует управление при отправке и ожидании готовности', () => {
    render(
      <VoiceLiveBar
        durationMs={1_000}
        liveLevels={[]}
        uploading
        pauseEnabled={false}
        sendEnabled={false}
        onPause={vi.fn()}
        onDiscard={vi.fn()}
        onSend={vi.fn()}
      />,
    );

    expect(
      (screen.getByRole('button', { name: 'Поставить запись на паузу' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Удалить запись' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Отправить голосовое' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Отправить голосовое' }).getAttribute('aria-busy'),
    ).toBe('true');
  });

  it('режим распознавания (#1300): правая кнопка — «Распознать», в отправке — «Распознаём запись…»', () => {
    const onSend = vi.fn();
    const { rerender } = render(
      <VoiceLiveBar
        durationMs={1_200}
        liveLevels={[]}
        voiceAction="transcribe"
        onPause={vi.fn()}
        onDiscard={vi.fn()}
        onSend={onSend}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Отправить голосовое' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Распознать' }));
    expect(onSend).toHaveBeenCalledTimes(1);

    rerender(
      <VoiceDraftBar
        draft={DRAFT}
        voiceAction="transcribe"
        uploading
        onDiscard={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const busy = screen.getByRole('button', { name: 'Распознаём запись…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');
  });

  it('VoiceDraftBar показывает волну, время, Play/Pause слева от волны, удаление и отправку', () => {
    const onDiscard = vi.fn();
    const onSend = vi.fn();

    render(<VoiceDraftBar draft={DRAFT} onDiscard={onDiscard} onSend={onSend} />);

    expect(screen.getByText('0:18')).toBeTruthy();
    const slider = screen.getByRole('slider', { name: 'Позиция воспроизведения' });
    expect(slider).toBeTruthy();

    // Локальное предпрослушивание черновика: play → пауза, скруббинг по клавишам.
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    fireEvent.click(screen.getByRole('button', { name: 'Прослушать запись' }));
    expect(playSpy).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(pauseSpy).toHaveBeenCalled();
    expect(onDiscard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }));
    expect(onSend).toHaveBeenCalledTimes(1);
    playSpy.mockRestore();
    pauseSpy.mockRestore();
  });

  it('VoiceDraftBar блокирует кнопки на время отправки', () => {
    render(<VoiceDraftBar draft={DRAFT} uploading onDiscard={vi.fn()} onSend={vi.fn()} />);

    expect(
      (screen.getByRole('button', { name: 'Прослушать запись' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Удалить запись' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Отправить голосовое' }) as HTMLButtonElement).disabled,
    ).toBe(true);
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
