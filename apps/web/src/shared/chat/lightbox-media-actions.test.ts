// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  copyMediaImageToClipboard,
  formatMediaTimestamp,
  triggerMediaDownload,
} from './lightbox-media-actions.js';

/** Тесты утилит нижней панели медиа-галереи (#1465). */
describe('lightbox-media-actions (#1465)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('formatMediaTimestamp форматирует дату и возвращает пустую строку для битой даты', () => {
    expect(formatMediaTimestamp('not-a-date')).toBe('');
    const formatted = formatMediaTimestamp('2024-05-15T10:25:00.000Z');
    expect(formatted).toContain('2024');
    expect(formatted).toContain(',');
  });

  it('triggerMediaDownload создаёт временную ссылку с именем файла и кликает по ней', () => {
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    triggerMediaDownload('/api/v1/files/f-1', 'plan.png');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('a[download="plan.png"]')).toBeNull();
  });

  it('copyMediaImageToClipboard копирует PNG в системный буфер обмена и бросает ошибку при сбое API', async () => {
    await expect(copyMediaImageToClipboard('/img.png')).rejects.toThrow(
      'Clipboard image API unavailable',
    );

    const write = vi.fn().mockResolvedValue(undefined);
    const pngBlob = new Blob(['png-bytes'], { type: 'image/png' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: async () => pngBlob }));
    vi.stubGlobal(
      'ClipboardItem',
      class MockClipboardItem {
        constructor(public readonly items: Record<string, Blob>) {}
      },
    );
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write },
    });

    await copyMediaImageToClipboard('/img.png');
    expect(write).toHaveBeenCalledTimes(1);
    await expect(copyMediaImageToClipboard('https://evil.example/a.png')).rejects.toThrow(
      'Unsafe media URL',
    );
    await expect(copyMediaImageToClipboard('//evil.example/a.png')).rejects.toThrow(
      'Unsafe media URL',
    );

    vi.unstubAllGlobals();
  });
});
