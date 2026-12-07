// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { AdaptiveSheet } from './adaptive-sheet.js';

describe('AdaptiveSheet', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит заголовок, описание, содержимое и закрывается по кнопке закрытия и ручке', () => {
    const onOpenChange = vi.fn();
    render(
      <AdaptiveSheet
        open
        onOpenChange={onOpenChange}
        title="Фильтры"
        description="Выберите параметры"
      >
        <div>Содержимое шторки</div>
      </AdaptiveSheet>,
    );

    expect(screen.getByText('Фильтры')).toBeTruthy();
    expect(screen.getByText('Выберите параметры')).toBeTruthy();
    expect(screen.getByText('Содержимое шторки')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.dragHandleLabel }));
    expect(onOpenChange).toHaveBeenCalledTimes(2);
  });

  it('закрывается свайпом вниз за верхнюю ручку при смещении >= 72px', async () => {
    const onOpenChange = vi.fn();
    render(
      <AdaptiveSheet open onOpenChange={onOpenChange} title="Действия">
        <span>Контент</span>
      </AdaptiveSheet>,
    );

    const handleBtn = screen.getByRole('button', { name: ui.mobile.sheet.dragHandleLabel });
    const dragArea = handleBtn.parentElement!;

    fireEvent.pointerDown(dragArea, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(dragArea, { clientY: 190, pointerId: 1 });
    fireEvent.pointerUp(dragArea, { clientY: 190, pointerId: 1 });

    // Лист доезжает вниз от пальца и только потом закрывается.
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
