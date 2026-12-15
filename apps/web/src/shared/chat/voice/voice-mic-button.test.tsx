// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import type { VoiceHoldBinding } from './use-voice-hold.js';
import { VoiceMicButton } from './voice-mic-button.js';

/** Проводка кнопки микрофона: мобильный жест vs клик на ПК (#1301). */

function makeHold(): VoiceHoldBinding {
  return {
    enabled: true,
    state: { phase: 'idle', cancelArmed: false, lockArmed: false, leftPx: 0, upPx: 0 },
    handlers: {
      onPointerDown: vi.fn(),
      onClick: vi.fn(),
      onContextMenu: vi.fn(),
    },
  };
}

describe('VoiceMicButton (#1301)', () => {
  afterEach(() => {
    cleanup();
  });

  it('на мобильном вешает жест удержания и гасит контекстное меню', () => {
    const hold = makeHold();
    const onStart = vi.fn();
    render(<VoiceMicButton align="self-center" hold={hold} onStart={onStart} />);
    const button = screen.getByRole('button', { name: ui.chat.voiceRecordStart });

    fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true, clientX: 10, clientY: 10 });
    fireEvent.contextMenu(button);
    fireEvent.click(button);

    expect(hold.handlers.onPointerDown).toHaveBeenCalledTimes(1);
    expect(hold.handlers.onContextMenu).toHaveBeenCalledTimes(1);
    expect(hold.handlers.onClick).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    expect(button.className).toContain('touch-none');
  });

  it('на ПК оставляет клик и не включает жест', () => {
    const onStart = vi.fn();
    render(<VoiceMicButton align="self-center" onStart={onStart} />);
    const button = screen.getByRole('button', { name: ui.chat.voiceRecordStart });

    fireEvent.click(button);

    expect(onStart).toHaveBeenCalledTimes(1);
    expect(button.className).not.toContain('touch-none');
  });
});
