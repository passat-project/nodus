// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { SliderPanel } from './slider-panel.js';
import { hasOpenModalOverlay } from './slider-panel-focus.js';

// Видимость полосы и утилиты шапки вне провайдеров не тестируются здесь.
vi.mock('./rail-visibility.js', () => ({ useRailHidden: () => false }));
vi.mock('./global-utilities.js', () => ({
  GlobalUtilities: ({ surface }: { surface: string }) => (
    <div data-testid="global-utilities" data-surface={surface} />
  ),
}));

/** Поддельная WAAPI-анимация с отменой для проверки гонки закрытия (W16-03). */
interface FakeCancelableAnimation {
  onfinish: (() => void) | null;
  oncancel: (() => void) | null;
  cancel: ReturnType<typeof vi.fn>;
}

describe('SliderPanel: dormant-отмена и focus-trap поверх модалок (W16-03, W16-04)', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('переход в dormant во время анимации закрытия отменяет схлопывание без onClose (W16-03)', () => {
    const anims: FakeCancelableAnimation[] = [];
    Object.defineProperty(HTMLElement.prototype, 'animate', {
      configurable: true,
      value: () => {
        const anim: FakeCancelableAnimation = {
          onfinish: null,
          oncancel: null,
          cancel: vi.fn(() => anim.oncancel?.()),
        };
        anims.push(anim);
        return anim;
      },
    });
    const onClose = vi.fn();
    const { rerender } = render(
      <SliderPanel
        title="Карточка"
        onClose={onClose}
        sourceRect={{ x: 0, y: 0, width: 10, height: 10 }}
      >
        <div />
      </SliderPanel>,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(anims).toHaveLength(1);

    rerender(
      <SliderPanel
        title="Карточка"
        onClose={onClose}
        dormant
        sourceRect={{ x: 0, y: 0, width: 10, height: 10 }}
      >
        <div />
      </SliderPanel>,
    );
    expect(anims[0]?.cancel).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('Tab при открытой модалке поверх слайдера не перехватывается focus-trap панели (W16-04)', () => {
    render(
      <SliderPanel title="Карточка" onClose={vi.fn()}>
        <button type="button">Внутри</button>
      </SliderPanel>,
    );
    const modal = document.createElement('div');
    modal.setAttribute('data-slot', 'dialog-content');
    modal.setAttribute('data-state', 'open');
    document.body.append(modal);
    try {
      const event = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    } finally {
      modal.remove();
    }
  });

  it('hasOpenModalOverlay игнорирует открытый AttachmentViewer/Dialog в скрытом слоте вкладки (#1992)', () => {
    const hiddenSlot = document.createElement('div');
    hiddenSlot.setAttribute('data-tab-viewer-slot', 't1');
    hiddenSlot.setAttribute('data-tab-hidden', 'true');
    hiddenSlot.setAttribute('inert', '');

    const viewerDialog = document.createElement('div');
    viewerDialog.setAttribute('role', 'dialog');
    viewerDialog.setAttribute('aria-modal', 'true');
    viewerDialog.setAttribute('data-slot', 'dialog-content');
    hiddenSlot.append(viewerDialog);
    document.body.append(hiddenSlot);

    try {
      expect(hasOpenModalOverlay()).toBe(false);

      hiddenSlot.removeAttribute('data-tab-hidden');
      hiddenSlot.removeAttribute('inert');
      expect(hasOpenModalOverlay()).toBe(true);
    } finally {
      hiddenSlot.remove();
    }
  });
});
