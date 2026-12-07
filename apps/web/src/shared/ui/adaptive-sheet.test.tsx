// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { AdaptiveSheet } from './adaptive-sheet.js';

describe('AdaptiveSheet', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит заголовок и содержимое без лишнего крестика X и закрывается по ручке', () => {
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
    expect(screen.queryByRole('button', { name: ui.common.close })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: ui.mobile.sheet.dragHandleLabel }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('закрывается свайпом вниз за верхнюю ручку и из нижней части тела шторки', async () => {
    const onOpenChange = vi.fn();
    render(
      <AdaptiveSheet open onOpenChange={onOpenChange} title="Действия">
        <div>Нижний пункт меню</div>
      </AdaptiveSheet>,
    );

    // Свайп вниз прямо из тела шторки (под большим пальцем, не дотягиваясь до верха).
    const bodyItem = screen.getByText('Нижний пункт меню');
    const t1 = [{ clientX: 150, clientY: 500 }];
    const t2 = [{ clientX: 150, clientY: 520 }];
    const t3 = [{ clientX: 150, clientY: 620 }];
    fireEvent.touchStart(bodyItem, { touches: t1, changedTouches: t1 });
    fireEvent.touchMove(bodyItem, { touches: t2, changedTouches: t2 });
    fireEvent.touchMove(bodyItem, { touches: t3, changedTouches: t3 });
    fireEvent.touchEnd(bodyItem, { touches: [], changedTouches: t3 });

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
