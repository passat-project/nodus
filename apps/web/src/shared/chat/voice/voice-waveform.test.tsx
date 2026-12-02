// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { VoiceWaveform } from './voice-waveform.js';

/** Тесты интерактивной волны-скруббера `VoiceWaveform` (#1172). */

describe('VoiceWaveform', () => {
  afterEach(() => {
    cleanup();
  });

  it('поддерживает клик, перетаскивание pointer capture и fallback-волну при пустых пиках', () => {
    const onSeek = vi.fn();
    render(
      <VoiceWaveform
        peaks={null}
        progress={0.25}
        durationMs={20_000}
        onSeek={onSeek}
        surface="draft"
        barsCount={20}
      />,
    );

    const slider = screen.getByRole('slider', { name: ui.chat.voiceScrubber });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 0,
      right: 300,
      bottom: 28,
      width: 200,
      height: 28,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    const setCapture = vi.fn();
    const releaseCapture = vi.fn();
    Object.assign(slider, {
      setPointerCapture: setCapture,
      hasPointerCapture: () => true,
      releasePointerCapture: releaseCapture,
    });

    fireEvent.pointerDown(slider, { pointerId: 1, clientX: 150 });
    expect(setCapture).toHaveBeenCalledWith(1);
    expect(onSeek).toHaveBeenLastCalledWith(0.25);

    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 250 });
    expect(onSeek).toHaveBeenLastCalledWith(0.75);

    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 250 });
    expect(releaseCapture).toHaveBeenCalledWith(1);
  });

  it('управляется с клавиатуры (ArrowRight/ArrowLeft/Home/End/Space) и игнорирует ввод при disabled', () => {
    const onSeek = vi.fn();
    const onTogglePlay = vi.fn();
    const { rerender } = render(
      <VoiceWaveform
        peaks={[10, 50, 90, 30]}
        progress={0.5}
        durationMs={20_000}
        onSeek={onSeek}
        onTogglePlay={onTogglePlay}
        surface="outgoing"
      />,
    );

    const slider = screen.getByRole('slider', { name: ui.chat.voiceScrubber });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onSeek).toHaveBeenLastCalledWith(0.75);

    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(onSeek).toHaveBeenLastCalledWith(0.25);

    fireEvent.keyDown(slider, { key: 'Home' });
    expect(onSeek).toHaveBeenLastCalledWith(0);

    fireEvent.keyDown(slider, { key: 'End' });
    expect(onSeek).toHaveBeenLastCalledWith(1);

    fireEvent.keyDown(slider, { key: ' ' });
    expect(onTogglePlay).toHaveBeenCalledTimes(1);

    onSeek.mockClear();
    rerender(
      <VoiceWaveform
        peaks={[10, 50, 90, 30]}
        progress={0.5}
        durationMs={20_000}
        onSeek={onSeek}
        disabled
      />,
    );
    fireEvent.pointerDown(slider, { pointerId: 2, clientX: 50 });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onSeek).not.toHaveBeenCalled();
  });
});
