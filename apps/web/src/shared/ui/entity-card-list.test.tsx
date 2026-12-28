// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EntityCardList } from './entity-card-list.js';

afterEach(cleanup);

interface DemoItem {
  id: string;
  name: string;
  summary: string;
}

const ITEMS: DemoItem[] = [
  { id: '1', name: 'Правило уведомления', summary: 'Запись создана · шагов: 1' },
];

describe('EntityCardList (#1966)', () => {
  it('клик по карточке вызывает onOpen, клик по контролу в trailing — нет; обёртка trailing прижата self-end', () => {
    const onOpen = vi.fn();
    const onAction = vi.fn();

    render(
      <EntityCardList
        items={ITEMS}
        itemKey={(item) => item.id}
        label="Правила"
        icon={() => <span aria-hidden>⚡</span>}
        title={(item) => item.name}
        subtitle={(item) => item.summary}
        onOpen={onOpen}
        trailing={(item) => (
          <button type="button" onClick={() => onAction(item.id)}>
            Удалить
          </button>
        )}
      />,
    );

    const row = screen.getByRole('listitem');
    const actionBtn = screen.getByRole('button', { name: 'Удалить' });
    const trailingWrap = actionBtn.parentElement;

    // На узких ширинах (< 620px) trailing прижимается self-end, оставляя пустую левую часть нижней строки кликабельной.
    expect(trailingWrap?.className).toContain('self-end');
    expect(trailingWrap?.className).toContain('@[620px]/entity-list:self-auto');

    // Клик по самой карточке (в т.ч. по пустой области <li>) открывает элемент.
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(ITEMS[0], row);

    // Клик по контролу внутри trailing не проваливается в onOpen.
    fireEvent.click(actionBtn);
    expect(onAction).toHaveBeenCalledWith('1');
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('поддерживает выбор строк (selection) без вызова onOpen при переключении чекбокса', () => {
    const onOpen = vi.fn();
    const toggle = vi.fn();
    const selection = {
      selected: new Set<string>(['1']),
      toggle,
      toggleAll: vi.fn(),
      clear: vi.fn(),
      size: 1,
    };

    render(
      <EntityCardList
        items={ITEMS}
        itemKey={(item) => item.id}
        label="Правила"
        selection={selection as never}
        icon={() => <span aria-hidden>⚡</span>}
        title={(item) => item.name}
        onOpen={onOpen}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox'));
    expect(toggle).toHaveBeenCalledWith('1');
    expect(onOpen).not.toHaveBeenCalled();
  });
});
