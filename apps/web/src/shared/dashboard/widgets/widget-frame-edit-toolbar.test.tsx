// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WidgetFrameEditToolbar } from './widget-frame-edit-toolbar.js';

afterEach(() => {
  cleanup();
});

/** Тесты адаптивного тулбара редактирования виджета (#1538). */
describe('WidgetFrameEditToolbar (#1538)', () => {
  it('вызывает настройку, дублирование и удаление без всплытия клика, на узкой карточке даёт компактное меню', () => {
    const onSelect = vi.fn();
    const onDuplicate = vi.fn();
    const onRemove = vi.fn();
    const parentClick = vi.fn();

    render(
      <div onClick={parentClick}>
        <WidgetFrameEditToolbar
          widgetId="w-1"
          isSelected
          onSelect={onSelect}
          onDuplicate={onDuplicate}
          onRemove={onRemove}
        />
      </div>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Настроить виджет' }));
    fireEvent.click(screen.getByRole('button', { name: 'Дублировать' }));
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
    expect(onSelect).toHaveBeenCalledWith('w-1');
    expect(onDuplicate).toHaveBeenCalledWith('w-1');
    expect(onRemove).toHaveBeenCalledWith('w-1');
    expect(parentClick).not.toHaveBeenCalled();

    // Компактный триггер «⋯» для узких карточек (< 180px) встроен в шапку без absolute-наложения.
    const compactBtn = screen.getByRole('button', { name: 'Действия виджета' });
    expect(compactBtn.className).not.toContain('absolute');
  });
});
