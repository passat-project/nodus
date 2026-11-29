// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STICKER_HOLD_MS, StickerPreviewOverlay, useStickerPreview } from './sticker-preview.js';

const A = { url: '/a.webp', mime: 'image/webp', emojis: ['😀'] };
const B = { url: '/b.webp', mime: 'image/webp', emojis: ['🔥'] };

function Harness({ onPick }: { onPick: (id: string) => void }) {
  const preview = useStickerPreview();
  return (
    <>
      <button type="button" {...preview.bind(A)} onClick={() => onPick('a')}>
        a
      </button>
      <button type="button" {...preview.bind(B)} onClick={() => onPick('b')}>
        b
      </button>
      <StickerPreviewOverlay sticker={preview.sticker} />
    </>
  );
}

const overlayImg = () =>
  document.body.querySelector('[data-slot="sticker-preview"] img')?.getAttribute('src') ?? null;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('предпросмотр стикера при зажатии (#1095)', () => {
  it('короткий клик отправляет, предпросмотра нет', () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    fireEvent.pointerDown(screen.getByText('a'), { button: 0 });
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByText('a'));
    expect(onPick).toHaveBeenCalledWith('a');
    expect(overlayImg()).toBeNull();
  });

  it('зажатие — крупно по центру, ведение переключает, отпускание закрывает без отправки', () => {
    const onPick = vi.fn();
    render(<Harness onPick={onPick} />);
    fireEvent.pointerDown(screen.getByText('a'), { button: 0 });
    act(() => {
      vi.advanceTimersByTime(STICKER_HOLD_MS);
    });
    expect(overlayImg()).toBe('/a.webp');

    fireEvent.pointerEnter(screen.getByText('b'));
    expect(overlayImg()).toBe('/b.webp');

    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByText('a'));
    expect(overlayImg()).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('Esc закрывает предпросмотр', () => {
    render(<Harness onPick={vi.fn()} />);
    fireEvent.pointerDown(screen.getByText('a'), { button: 0 });
    act(() => {
      vi.advanceTimersByTime(STICKER_HOLD_MS);
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(overlayImg()).toBeNull();
  });
});
