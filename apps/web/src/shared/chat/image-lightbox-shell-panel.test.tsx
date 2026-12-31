// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import type { GalleryMediaItem, MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ImageLightbox } from './image-lightbox.js';
import { resolveLightboxChromeTop } from './lightbox-chrome.js';

/**
 * Верхний хром лайтбокса внутри мягкой рамы (#2032, #2084):
 * - в десктоп-оболочке верхняя кромка мягкой рамы лежит на `40 + 10 = 50 px`
 *   (панель окна `40 px` + `mt-2` = `10 px` при `--ui-scale: 1.25`), поэтому
 *   пилюля кнопок (`60 px`, половина `30 px`) центрируется не выше оси `TopBar`
 *   (`85 px` → верх `55 px`, строго внутри главного плавающего окна);
 * - в браузере (панели нет, кромка рамы `10 px`) центр не выше `45 px`
 *   (верх `15 px`), чтобы пилюля не выпирала за раму на экранах `720–1080 px`.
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

const videoItem: GalleryMediaItem = {
  id: 'v1',
  mediaKind: 'video',
  conversationId: 'c1',
  messageId: 'm1',
  threadRootId: null,
  seq: 1,
  sortOrder: 0,
  caption: '',
  textFormat: 'plain',
  createdAt: '2026-12-30T10:00:00.000Z',
  author: {
    id: 'u1',
    displayName: 'Борис Ночной',
    avatarUrl: null,
  },
  attachment: {
    ...image,
    id: 'v1',
    name: 'clip.mp4',
    mime: 'video/mp4',
    kind: 'file',
    previewKind: 'video',
    url: '/demo/clip.mp4',
    thumbnailUrl: null,
  },
};

/** Половина высоты пилюли (кнопка `size-10` + `p-1` при `--ui-scale: 1.25`). */
const TOP_BAR_HALF = 30;
/** Верхняя кромка мягкой рамы при `--ui-scale: 1.25` (`mt-2` = `0.5rem` = `10 px`). */
const SOFT_FRAME_TOP_DESKTOP = 10;

function setViewportHeight(height: number) {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(height);
}

afterEach(() => {
  cleanup();
  delete window.nodusDesktop;
  document.documentElement.style.fontSize = '';
  vi.restoreAllMocks();
});

describe('ImageLightbox — верхний хром внутри главного плавающего окна (#2032, #2084)', () => {
  it('в оболочке (панель 40 px, окно 1080 px) верх пилюли ниже границы мягкой рамы (50 px)', () => {
    window.nodusDesktop = { shellVersion: '1.0.0', platform: 'windows' } as never;
    document.documentElement.style.fontSize = '20px';
    setViewportHeight(1080);
    render(<ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);

    const toolbar = screen.getByRole('toolbar');
    const center = Number.parseFloat(toolbar.style.top);
    expect(center).toBe(85);
    expect(center - TOP_BAR_HALF).toBeGreaterThan(40 + SOFT_FRAME_TOP_DESKTOP);
  });

  it('в браузере на 1080 px и 800 px верх пилюли не выпирает за границу мягкой рамы (10 px)', () => {
    document.documentElement.style.fontSize = '20px';
    setViewportHeight(1080);
    const { rerender } = render(
      <ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />,
    );

    const toolbar = screen.getByRole('toolbar');
    expect(Number.parseFloat(toolbar.style.top)).toBe(45);
    expect(Number.parseFloat(toolbar.style.top) - TOP_BAR_HALF).toBeGreaterThan(
      SOFT_FRAME_TOP_DESKTOP,
    );

    setViewportHeight(800);
    window.dispatchEvent(new Event('resize'));
    rerender(<ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);
    expect(Number.parseFloat(toolbar.style.top)).toBe(45);
  });

  it('в браузере пересчитывает позицию на resize при смене --ui-scale без изменения высоты', () => {
    document.documentElement.style.fontSize = '16px';
    setViewportHeight(800);
    render(<ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);

    const toolbar = screen.getByRole('toolbar');
    expect(Number.parseFloat(toolbar.style.top)).toBe(36);

    // Расширение окна через брейкпоинт 768 px меняет `--ui-scale` (1 → 1.25) при той же высоте.
    act(() => {
      document.documentElement.style.fontSize = '20px';
      window.dispatchEvent(new Event('resize'));
    });
    expect(Number.parseFloat(toolbar.style.top)).toBe(45);
  });

  it('resolveLightboxChromeTop: учитывает мягкую раму, панель оболочки и масштаб интерфейса', () => {
    // Десктопный масштаб 1.25: браузер (45 px) и оболочка (85 px).
    expect(resolveLightboxChromeTop(1080, 0, 1.25)).toBe(45);
    expect(resolveLightboxChromeTop(800, 0, 1.25)).toBe(45);
    expect(resolveLightboxChromeTop(1080, 40, 1.25)).toBe(85);
    // Мобильный масштаб 1.0: центр по оси TopBar (`8 + 28 = 36 px`, верх `12 px` > `8 px`).
    expect(resolveLightboxChromeTop(800, 0, 1)).toBe(36);
    // На высоком окне предпочтительная середина поля (7,5% / 2) уже ниже оси TopBar — не поднимаем.
    expect(resolveLightboxChromeTop(3000, 40, 1.25)).toBeCloseTo(112.5, 5);
    expect(resolveLightboxChromeTop(1440, 0, 1.25)).toBeCloseTo(54, 5);
  });

  it('пилюля имеет ровный внутренний отступ `p-1`, а у видео крестик без лишнего `ml-1`', () => {
    setViewportHeight(1080);
    const { rerender } = render(
      <ImageLightbox images={[image]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />,
    );

    const photoClose = screen.getByRole('button', { name: ui.common.close });
    expect(photoClose.className).toContain('ml-1');
    expect(photoClose.className).toContain('rounded-xl');
    expect(photoClose.parentElement?.className).toContain('p-1');
    expect(photoClose.parentElement?.className).not.toContain('pr-2');

    rerender(<ImageLightbox items={[videoItem]} index={0} onIndex={vi.fn()} onClose={vi.fn()} />);
    const videoClose = screen.getByRole('button', { name: ui.common.close });
    expect(videoClose.className).not.toContain('ml-1');
    expect(videoClose.parentElement?.className).toContain('p-1');
  });
});
