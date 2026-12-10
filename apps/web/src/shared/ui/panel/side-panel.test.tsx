// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { SidePanel } from './side-panel.js';

// jsdom не реализует scrollIntoView, вызываемый Radix Select при открытии (gotcha frontend.md).
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = vi.fn();
}

afterEach(cleanup);

/** Проверяет, что закрытие `SidePanel` закрывает все вложенные порталы (`Popover`, `Select`, `DropdownMenu`). */
function PanelWithOverlays({
  open,
  onControlledChange,
}: {
  open: boolean;
  onControlledChange: (next: boolean) => void;
}) {
  const [controlledOpen, setControlledOpen] = useState(false);
  return (
    <SidePanel open={open} title="Статус" onClose={() => void 0}>
      <Popover>
        <PopoverTrigger asChild>
          <button type="button">Открыть неконтролируемый поповер</button>
        </PopoverTrigger>
        <PopoverContent>Содержимое неконтролируемого поповера</PopoverContent>
      </Popover>

      <Popover
        open={controlledOpen}
        onOpenChange={(next) => {
          setControlledOpen(next);
          onControlledChange(next);
        }}
      >
        <PopoverTrigger asChild>
          <button type="button">Открыть контролируемый поповер</button>
        </PopoverTrigger>
        <PopoverContent>Содержимое контролируемого поповера</PopoverContent>
      </Popover>

      <Select defaultValue="a">
        <SelectTrigger aria-label="Группа">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">Вариант А</SelectItem>
          <SelectItem value="b">Вариант Б</SelectItem>
        </SelectContent>
      </Select>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button">Открыть меню</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Пункт меню</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidePanel>
  );
}

describe('SidePanel: скрытие вложенных поповеров и списков при закрытии (#1380)', () => {
  it('закрывает неконтролируемый и контролируемый Popover при переходе open: true → false', () => {
    const onControlledChange = vi.fn();
    const { rerender } = render(<PanelWithOverlays open onControlledChange={onControlledChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Открыть неконтролируемый поповер' }));
    expect(screen.getByText('Содержимое неконтролируемого поповера')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Открыть контролируемый поповер' }));
    expect(screen.getByText('Содержимое контролируемого поповера')).toBeTruthy();

    // Закрываем панель (как при клике на пустое место канваса): оба портала должны исчезнуть.
    rerender(<PanelWithOverlays open={false} onControlledChange={onControlledChange} />);
    expect(screen.queryByText('Содержимое неконтролируемого поповера')).toBeNull();
    expect(screen.queryByText('Содержимое контролируемого поповера')).toBeNull();
    expect(onControlledChange).toHaveBeenLastCalledWith(false);

    // Повторное открытие панели не восстанавливает старые открытые поповеры.
    rerender(<PanelWithOverlays open onControlledChange={onControlledChange} />);
    expect(screen.queryByText('Содержимое неконтролируемого поповера')).toBeNull();
    expect(screen.queryByText('Содержимое контролируемого поповера')).toBeNull();
  });

  it('закрывает открытый Select и DropdownMenu при закрытии SidePanel', () => {
    const onControlledChange = vi.fn();
    const { rerender } = render(<PanelWithOverlays open onControlledChange={onControlledChange} />);

    const selectTrigger = screen.getByRole('combobox', { name: 'Группа' });
    fireEvent.keyDown(selectTrigger, { key: 'ArrowDown' });
    expect(screen.getByRole('option', { name: 'Вариант Б' })).toBeTruthy();

    rerender(<PanelWithOverlays open={false} onControlledChange={onControlledChange} />);
    expect(screen.queryByRole('option', { name: 'Вариант Б' })).toBeNull();

    rerender(<PanelWithOverlays open onControlledChange={onControlledChange} />);
    const menuBtn = screen.getByRole('button', { name: 'Открыть меню' });
    fireEvent.keyDown(menuBtn, { key: 'Enter' });
    expect(screen.getByRole('menuitem', { name: 'Пункт меню' })).toBeTruthy();

    rerender(<PanelWithOverlays open={false} onControlledChange={onControlledChange} />);
    expect(screen.queryByRole('menuitem', { name: 'Пункт меню' })).toBeNull();
  });
});
