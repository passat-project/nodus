// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { MessageAttachment } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ImageLightbox } from './image-lightbox.js';
import { resolveLightboxChromeTop } from './lightbox-chrome.js';

/**
 * Верхний хром лайтбокса в десктоп-оболочке (#2032): панель окна высотой 40 px
 * лежит выше слоя вкладки (z-[85] против z-[70]), поэтому панель масштаба и
 * крестик должны начинаться ниже неё. В браузере геометрия прежняя.
 */

const image: MessageAttachment = {
  id: 'f1',
  fileId: '00000000-0000-4000-8000-000000000001',
  name: 'foto.png',
  size: 1000,
  mime: 'image/png',
  kind: 'image',
  url: '/demo/site-1.png',
  thumbnailUrl: '/demo/site-1.png',
  previewKind: 'image',
  pdfUrl: null,
  width: 1200,
  height: 800,
};

/** Половина высоты панели (кнопка size-10 + p-1 при --ui-scale 1.25). */
const TOP_BAR_HALF = 30;

function setViewportHeight(height: number) {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
}

afterEach(() => {
  cleanup();
  delete window.nodusDesktop;
  vi.restoreAllMocks();
});

describe('ImageLightbox — верхний хром под панелью оболочки (#2032)', () => {
  it('в оболочке (панель 40 px, окно 1080 px) верхняя кромка тулбара ниже 40 px', () => {
    window.nodusDesktop = { shellVersion: '1.0.0', platform: 'windows' } as never;
    setViewportHeight(1080);
    render(<ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);

    const toolbar = screen.getByRole('toolbar');
    const center = Number.parseFloat(toolbar.style.top);
    expect(center).toBe(78);
    expect(center - TOP_BAR_HALF).toBeGreaterThan(40);
  });

  it('в браузере (панели нет) позиция прежняя — середина поля 7,5%', () => {
    setViewportHeight(1080);
    render(<ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);

    const toolbar = screen.getByRole('toolbar');
    expect(Number.parseFloat(toolbar.style.top)).toBeCloseTo(40.5, 5);
  });

  it('resolveLightboxChromeTop: 0 — прежняя формула, 40 — сдвиг под панель и зазор', () => {
    expect(resolveLightboxChromeTop(1080, 0)).toBeCloseTo(40.5, 5);
    expect(resolveLightboxChromeTop(1080, 40)).toBe(78);
    // На высоком окне предпочтительная середина (7,5%) уже ниже кромки — не сдвигаем.
    expect(resolveLightboxChromeTop(3000, 40)).toBeCloseTo(112.5, 5);
  });
});
