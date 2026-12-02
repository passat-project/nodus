// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Fire = (target: Element, visible: boolean) => void;
const h = vi.hoisted(() => ({ fire: undefined as Fire | undefined }));

beforeEach(() => {
  class FakeObserver {
    constructor(callback: (entries: { target: Element; isIntersecting: boolean }[]) => void) {
      h.fire = (target, visible) => callback([{ target, isIntersecting: visible }]);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('LazyStickerGlyph — стикер грузится и играет только видимым (#1094)', () => {
  it('до подхода к видимой области медиа нет; видео играет на виду и встаёт вне его', async () => {
    const { LazyStickerGlyph } = await import('./sticker-lazy-glyph.js');
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const { container } = render(
      <LazyStickerGlyph url="/s.webm" mime="video/webm" className="size-14" />,
    );
    const cell = container.firstElementChild!;
    expect(container.querySelector('video')).toBeNull();

    act(() => h.fire!(cell, true));
    expect(container.querySelector('video')?.getAttribute('src')).toBe('/s.webm');
    expect(play).toHaveBeenCalled();

    act(() => h.fire!(cell, false));
    expect(pause).toHaveBeenCalled();
    expect(container.querySelector('video')).not.toBeNull();
  });

  it('картинка — по подходу к виду, без блокирующего декодирования', async () => {
    const { LazyStickerGlyph } = await import('./sticker-lazy-glyph.js');
    const { container } = render(<LazyStickerGlyph url="/s.webp" mime="image/webp" alt="😀" />);
    act(() => h.fire!(container.firstElementChild!, true));
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('/s.webp');
    expect(img.getAttribute('decoding')).toBe('async');
  });

  it('при переданном stickerId использует прогретый blob URL из кэша (#1198)', async () => {
    const cache = await import('./sticker-media-cache.js');
    vi.spyOn(cache, 'getCachedStickerUrl').mockReturnValue('blob:prewarmed-1');
    const { LazyStickerGlyph } = await import('./sticker-lazy-glyph.js');
    const { container } = render(
      <LazyStickerGlyph stickerId="st-1" url="/remote-signed.webp" mime="image/webp" alt="🔥" />,
    );
    act(() => h.fire!(container.firstElementChild!, true));
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:prewarmed-1');
    vi.restoreAllMocks();
  });

  it('при холодном кэше асинхронно резолвит blob URL через resolveStickerMediaUrl (#1198)', async () => {
    const cache = await import('./sticker-media-cache.js');
    vi.spyOn(cache, 'getCachedStickerUrl').mockReturnValue(null);
    vi.spyOn(cache, 'resolveStickerMediaUrl').mockResolvedValue('blob:resolved-2');
    const { LazyStickerGlyph } = await import('./sticker-lazy-glyph.js');
    const { container } = render(
      <LazyStickerGlyph stickerId="st-2" url="/remote-signed-2.webp" mime="image/webp" alt="✨" />,
    );
    await act(async () => {
      h.fire!(container.firstElementChild!, true);
      await Promise.resolve();
    });
    const img = container.querySelector('img')!;
    expect(img.getAttribute('src')).toBe('blob:resolved-2');
    vi.restoreAllMocks();
  });
});
