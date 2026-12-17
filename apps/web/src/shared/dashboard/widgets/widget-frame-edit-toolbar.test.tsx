// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WidgetFrameEditToolbar } from './widget-frame-edit-toolbar.js';

afterEach(() => {
  cleanup();
});

/** Открывает компактное меню Radix нажатием Enter на триггере «⋯». */
async function openCompactMenu() {
  const trigger = screen.getByRole('button', { name: 'Действия виджета' });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await waitFor(() => expect(screen.getByRole('menu')).not.toBeNull());
}

/** Тесты адаптивного тулбара редактирования виджета (#1538). */
describe('WidgetFrameEditToolbar (#1538)', () => {
  it('вызывает настройку, дублирование и удаление без всплытия клика и pointerDown', () => {
    const onSelect = vi.fn();
    const onDuplicate = vi.fn();
    const onRemove = vi.fn();
    const parentClick = vi.fn();
    const parentPointerDown = vi.fn();

    render(
      <div onClick={parentClick} onPointerDown={parentPointerDown}>
        <WidgetFrameEditToolbar
          widgetId="w-1"
          isSelected
          onSelect={onSelect}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
        />
      </div>,
    );

    const configureBtn = screen.getByRole('button', { name: 'Настроить виджет' });
    fireEvent.pointerDown(configureBtn);
    fireEvent.click(configureBtn);
    fireEvent.click(screen.getByRole('button', { name: 'Дублировать' }));
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));

    expect(onSelect).toHaveBeenCalledWith('w-1');
    expect(onDuplicate).toHaveBeenCalledWith('w-1');
    expect(onRemove).toHaveBeenCalledWith('w-1');
    expect(parentClick).not.toHaveBeenCalled();
    expect(parentPointerDown).not.toHaveBeenCalled();
  });

  it('на узкой карточке даёт компактное меню «⋯» без absolute и выполняет все 3 действия', async () => {
    const onSelect = vi.fn();
    const onDuplicate = vi.fn();
    const onRemove = vi.fn();

    render(
      <WidgetFrameEditToolbar
        widgetId="w-2"
        isSelected={false}
        onSelect={onSelect}
        onDuplicate={onDuplicate}
        onRemove={onRemove}
      />,
    );

    const compactBtn = screen.getByRole('button', { name: 'Действия виджета' });
    expect(compactBtn.className).not.toContain('absolute');

    await openCompactMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Настроить виджет' }));
    expect(onSelect).toHaveBeenCalledWith('w-2');

    await openCompactMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Дублировать' }));
    expect(onDuplicate).toHaveBeenCalledWith('w-2');

    await openCompactMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Удалить' }));
    expect(onRemove).toHaveBeenCalledWith('w-2');
  });
});
