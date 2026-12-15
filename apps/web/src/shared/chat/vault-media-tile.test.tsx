// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { MediaTile } from './vault-media-tile.js';

describe('MediaTile (vault-media-tile)', () => {
  afterEach(cleanup);

  it('рендерит картинку с кнопкой перехода в чат и обрабатывает клик и Enter по ней без всплытия', () => {
    const onOpen = vi.fn();
    const onJump = vi.fn();

    const { container } = render(
      <MediaTile
        name="facade.jpg"
        meta="Иван · 12.12"
        src="/files/facade.jpg"
        onOpen={onOpen}
        onJump={onJump}
      />,
    );

    const img = container.querySelector('img[src="/files/facade.jpg"]');
    expect(img).toBeTruthy();
    expect(screen.getByText('facade.jpg')).toBeTruthy();
    expect(screen.getByText('Иван · 12.12')).toBeTruthy();

    const jumpButton = screen.getByRole('button', { name: ui.chat.showInChat });
    fireEvent.click(jumpButton);
    expect(onJump).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.keyDown(jumpButton, { key: 'Enter' });
    expect(onJump).toHaveBeenCalledTimes(2);
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'facade.jpg' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('рендерит видео карточки задачи без onJump и с бейджем длительности durationMs', () => {
    const onOpen = vi.fn();

    render(
      <MediaTile
        name="inspection.mp4"
        meta="Ольга · 14.12"
        src={undefined}
        isVideo
        durationMs={95_000}
        onOpen={onOpen}
      />,
    );

    expect(screen.queryByRole('button', { name: ui.chat.showInChat })).toBeNull();
    expect(screen.getByText('1:35')).toBeTruthy();
    expect(screen.getByText('inspection.mp4')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'inspection.mp4' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});
