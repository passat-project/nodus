// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRef } from 'react';
import type { Editor } from '@tiptap/react';

import { useAttachCaptionFocus } from './use-attach-caption-focus.js';

function makeEditor() {
  const dom = document.createElement('div');
  dom.setAttribute('contenteditable', 'true');
  dom.tabIndex = 0;
  document.body.appendChild(dom);
  const focus = vi.spyOn(dom, 'focus');
  const setTextSelection = vi.fn();
  const editor = {
    isDestroyed: false,
    view: { dom },
    state: { selection: { empty: true }, doc: { content: { size: 7 } } },
    commands: { setTextSelection },
  } as unknown as Editor;
  return { editor, dom, focus, setTextSelection };
}

function Harness({
  editor,
  renameActive = false,
}: {
  editor: Editor | null;
  renameActive?: boolean;
}) {
  const renameRef = useRef(renameActive);
  renameRef.current = renameActive;
  useAttachCaptionFocus(editor, renameRef);
  return null;
}

/**
 * Тесты супер-курсора окна вложений при внешнем перетаскивании (#1681).
 */
describe('useAttachCaptionFocus (#1681)', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('при неактивном окне запрашивает window.focus и мост, и дожимает каретку по первому focus', () => {
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const winFocus = vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    const bridgeFocus = vi.fn().mockResolvedValue(undefined);
    const prevBridge = window.nodusDesktop;
    window.nodusDesktop = {
      ...(prevBridge ?? {}),
      windowFocus: bridgeFocus,
    } as typeof window.nodusDesktop;

    try {
      const { editor, focus, setTextSelection } = makeEditor();
      render(<Harness editor={editor} />);

      expect(hasFocus).toHaveBeenCalled();
      expect(winFocus).toHaveBeenCalledTimes(1);
      expect(bridgeFocus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(setTextSelection).toHaveBeenCalledWith(7);

      // Первый возврат focus дожимает каретку и сразу снимает слушатель.
      window.dispatchEvent(new Event('focus'));
      expect(focus).toHaveBeenCalledTimes(2);
      window.dispatchEvent(new Event('focus'));
      expect(focus).toHaveBeenCalledTimes(2);
    } finally {
      window.nodusDesktop = prevBridge;
    }
  });

  it('снимает одноразовый слушатель focus через 500 мс и не перехватывает фокус из другого поля', () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    vi.spyOn(window, 'focus').mockImplementation(() => undefined);

    const otherInput = document.createElement('input');
    document.body.appendChild(otherInput);
    otherInput.focus();

    const { editor, focus } = makeEditor();
    render(<Harness editor={editor} />);
    expect(focus).not.toHaveBeenCalled();

    vi.advanceTimersByTime(500);
    window.dispatchEvent(new Event('focus'));
    expect(focus).not.toHaveBeenCalled();
  });
});
