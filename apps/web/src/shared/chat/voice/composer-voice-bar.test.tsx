// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ComposerVoiceBar,
  resolveComposerVoiceBarMode,
  type ComposerVoiceBarInput,
} from './composer-voice-bar.js';

const IDLE_HOLD = {
  state: { phase: 'idle' as const, cancelArmed: false, lockArmed: false, leftPx: 0, upPx: 0 },
};
const DRAFT = {
  blob: new Blob(['x'], { type: 'audio/webm' }),
  objectUrl: 'blob:voice-draft',
  mime: 'audio/webm',
  ext: 'webm',
  durationMs: 4_000,
  waveform: [15, 50, 80],
};

function makeVoice(overrides: Partial<ComposerVoiceBarInput> = {}): ComposerVoiceBarInput {
  return {
    durationMs: 4_000,
    liveLevels: [20, 60],
    draft: null,
    isRecording: false,
    isUploading: false,
    hasDraft: false,
    hold: IDLE_HOLD,
    pause: vi.fn(async () => undefined),
    discard: vi.fn(),
    sendVoice: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('ComposerVoiceBar (#1301)', () => {
  afterEach(() => {
    cleanup();
  });

  it('resolveComposerVoiceBarMode выбирает состояние строки', () => {
    expect(
      resolveComposerVoiceBarMode(
        makeVoice({
          hold: {
            state: { ...IDLE_HOLD.state, phase: 'holding' as const, leftPx: 20 },
          },
        }),
      ),
    ).toBe('hold');
    expect(resolveComposerVoiceBarMode(makeVoice({ isRecording: true }))).toBe('live');
    expect(resolveComposerVoiceBarMode(makeVoice({ isUploading: true }))).toBe('live');
    expect(resolveComposerVoiceBarMode(makeVoice({ isUploading: true, draft: DRAFT }))).toBe(
      'draft',
    );
    expect(resolveComposerVoiceBarMode(makeVoice({ hasDraft: true, draft: DRAFT }))).toBe('draft');
    expect(
      resolveComposerVoiceBarMode(
        makeVoice({
          hold: { state: { ...IDLE_HOLD.state, phase: 'locked' as const, lockArmed: true } },
        }),
      ),
    ).toBe('live');
    expect(resolveComposerVoiceBarMode(makeVoice())).toBe('input');
  });

  it('UI-режим не рендерит голосовую строку', () => {
    const { container } = render(<ComposerVoiceBar voice={makeVoice()} />);
    expect(container.firstChild).toBeNull();
  });

  it('рисует удержание и живую запись и пробрасывает действия', async () => {
    const holdVoice = makeVoice({
      hold: { state: { ...IDLE_HOLD.state, phase: 'holding' as const } },
    });
    const { rerender } = render(<ComposerVoiceBar voice={holdVoice} />);
    expect(screen.getByText('Влево для отмены')).toBeTruthy();
    expect(screen.getByText('Замок')).toBeTruthy();

    const liveVoice = makeVoice({ isRecording: true });
    rerender(<ComposerVoiceBar voice={liveVoice} />);
    fireEvent.click(screen.getByRole('button', { name: 'Поставить запись на паузу' }));
    expect(liveVoice.pause).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(liveVoice.discard).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }));
    expect(liveVoice.sendVoice).toHaveBeenCalledTimes(1);
  });

  it('рисует черновик и отправляет его по кнопке', () => {
    const voice = makeVoice({ hasDraft: true, draft: DRAFT });
    render(<ComposerVoiceBar voice={voice} />);
    expect(screen.getByRole('slider', { name: 'Позиция воспроизведения' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отправить голосовое' }));
    expect(voice.sendVoice).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Удалить запись' }));
    expect(voice.discard).toHaveBeenCalledTimes(1);
  });
});
