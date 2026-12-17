// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_CUSTOM_WALLPAPER_DATA_URL_LEN } from './chat-wallpapers.js';
import { compressCustomWallpaper } from './chat-wallpaper-upload.js';

const originalImage = globalThis.Image;

afterEach(() => {
  vi.restoreAllMocks();
  globalThis.Image = originalImage;
});

/** Подменяет глобальный `Image` так, чтобы `onload`/`onerror` срабатывали детерминированно. */
function mockBrowserImage(mode: 'load' | 'error', width = 2000, height = 1000) {
  class FakeImage {
    naturalWidth = width;
    naturalHeight = height;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    set src(_value: string) {
      queueMicrotask(() => {
        if (mode === 'load') this.onload?.();
        else this.onerror?.();
      });
    }
  }
  globalThis.Image = FakeImage as unknown as typeof Image;
}

describe('compressCustomWallpaper (#1652)', () => {
  it('отклоняет файл больше 15 МБ до декодирования', async () => {
    const bigFile = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(bigFile, 'size', { value: 16 * 1024 * 1024 });

    await expect(compressCustomWallpaper(bigFile)).rejects.toThrow();
  });

  it('сжимает изображение в WebP, освобождает canvas и отзывает objectUrl', async () => {
    mockBrowserImage('load', 3200, 1600);
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-1');

    const drawImage = vi.fn();
    const clearRect = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
      clearRect,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/webp;base64,OK');

    const file = new File(['img'], 'photo.jpg', { type: 'image/jpeg' });
    const result = await compressCustomWallpaper(file);

    expect(result).toBe('data:image/webp;base64,OK');
    expect(drawImage).toHaveBeenCalled();
    expect(clearRect).toHaveBeenCalled();
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-1');
  });

  it('переходит на JPEG fallback и ступенчато понижает размер, пока результат не уложится в лимит', async () => {
    mockBrowserImage('load', 2400, 1200);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-2');

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      clearRect: vi.fn(),
    } as unknown as CanvasRenderingContext2D);

    let callCount = 0;
    const hugeJpeg = `data:image/jpeg;base64,${'A'.repeat(MAX_CUSTOM_WALLPAPER_DATA_URL_LEN + 10)}`;
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation((type?: string) => {
      // Браузер не поддерживает webp → возвращает image/png, заставляя перейти на image/jpeg.
      if (type === 'image/webp') return 'data:image/png;base64,FALLBACK';
      callCount += 1;
      return callCount === 1 ? hugeJpeg : 'data:image/jpeg;base64,SMALL';
    });

    const file = new File(['img'], 'noisy.png', { type: 'image/png' });
    const result = await compressCustomWallpaper(file);

    expect(result).toBe('data:image/jpeg;base64,SMALL');
    expect(callCount).toBe(2);
  });

  it('отклоняет повреждённое изображение и всё равно освобождает objectUrl', async () => {
    mockBrowserImage('error');
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-err');

    const file = new File(['broken'], 'bad.png', { type: 'image/png' });
    await expect(compressCustomWallpaper(file)).rejects.toThrow();
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-err');
  });
});
