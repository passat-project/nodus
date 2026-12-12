import { describe, expect, it } from 'vitest';

import { lightboxFrameStyle, resolveLightboxSources } from './lightbox-frame.js';
import { videoFrameStyle } from './lightbox-video-frame.js';

describe('resolveLightboxSources — полный кадр это ОРИГИНАЛ, не миниатюра (#221)', () => {
  it('url оригинала в приоритете, миниатюра — только промежуточный кадр', () => {
    expect(
      resolveLightboxSources({
        url: '/files/a/content?sig=1',
        thumbnailUrl: '/files/t/content?sig=2',
      }),
    ).toEqual({ fullSrc: '/files/a/content?sig=1', thumbSrc: '/files/t/content?sig=2' });
  });

  it('равные источники не дублируются — один <img> без кросс-фейда', () => {
    expect(resolveLightboxSources({ url: '/x.png', thumbnailUrl: '/x.png' })).toEqual({
      fullSrc: '/x.png',
      thumbSrc: null,
    });
  });

  it('без url (старые строки) — кадр из миниатюры, дубля нет', () => {
    expect(resolveLightboxSources({ url: null, thumbnailUrl: '/thumb.webp' })).toEqual({
      fullSrc: '/thumb.webp',
      thumbSrc: null,
    });
  });
});

describe('lightboxFrameStyle — кадр min(natural, 85%, 85vh·ratio), без апскейла (#221)', () => {
  it('крупный ландшафт: вписывается в экран, natural не ограничивает', () => {
    const frame = lightboxFrameStyle(2400, 1600); // ratio 1.5
    expect(frame).not.toBeNull();
    expect(frame!.width).toBe('min(85%, calc(85vh * 1.5), 2400px)');
    expect(frame!.aspectRatio).toBe('2400 / 1600');
  });

  it('портретный крупный: та же мин-цепочка с ratio < 1', () => {
    expect(lightboxFrameStyle(1080, 3840)!.width).toBe('min(85%, calc(85vh * 0.28125), 1080px)');
    expect(lightboxFrameStyle(1080, 3840)!.aspectRatio).toBe('1080 / 3840');
  });

  it('мелкая картинка: бокс = natural (апскейла нет,Telegram/PhotoPrism-канон)', () => {
    const frame = lightboxFrameStyle(640, 426);
    // float-хвост ratio не проверяем дословно — структура + natural-потолок
    expect(frame!.width).toMatch(/^min\(85%, calc\(85vh \* 1\.5023/);
    expect(frame!.width).toContain(', 640px)');
  });

  it('без габаритов — null (потоковый фолббек прошлой верстки)', () => {
    expect(lightboxFrameStyle(null, null)).toBeNull();
    expect(lightboxFrameStyle(0, 100)).toBeNull();
    expect(lightboxFrameStyle(100, -5)).toBeNull();
    expect(lightboxFrameStyle(undefined, undefined)).toBeNull();
  });
});

describe('videoFrameStyle — точный размер видео до loadedmetadata (#1465)', () => {
  it('возвращает downscale-only стиль с aspectRatio при известных габаритах', () => {
    expect(videoFrameStyle(1920, 1080)).toEqual({
      width: 'min(100%, calc((100vh - 11rem) * 1.7777777777777777), 1920px)',
      aspectRatio: '1920 / 1080',
    });
    expect(videoFrameStyle(null, null)).toBeUndefined();
    expect(videoFrameStyle(0, 480)).toBeUndefined();
  });
});
