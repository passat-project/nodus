// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CardTabAreas } from './card-tab-areas.js';
import { createCardTabsState, type CardTabsState } from './card-tabs-model.js';
import type { CardTabDef } from './card-tab-strip.js';

const TABS: CardTabDef[] = [
  { id: 'a', label: 'Альфа', icon: null },
  { id: 'b', label: 'Бета', icon: null },
  { id: 'c', label: 'Гамма', icon: null },
];

function oneGroup(): CardTabsState {
  return createCardTabsState([{ id: 'area-1', tabs: ['a', 'b'], active: 'a' }]);
}

function twoGroups(): CardTabsState {
  return createCardTabsState([
    { id: 'area-1', tabs: ['a', 'b'], active: 'a' },
    { id: 'area-2', tabs: ['c'], active: 'c' },
  ]);
}

afterEach(cleanup);

describe('CardTabAreas: клик, клавиатура, меню (WCAG 2.5.7)', () => {
  it('клик по вкладке активирует её', () => {
    const onStateChange = vi.fn();
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={oneGroup()}
        onStateChange={onStateChange}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600]}
      />,
    );
    fireEvent.click(screen.getByRole('tab', { name: /Бета/ }));
    expect(onStateChange).toHaveBeenCalledTimes(1);
    expect(onStateChange.mock.calls[0]?.[0].groups[0].active).toBe('b');
  });

  it('←/→ переключают соседнюю вкладку и объявляют фокус', () => {
    const onStateChange = vi.fn();
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={oneGroup()}
        onStateChange={onStateChange}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600]}
      />,
    );
    const tablist = screen.getByRole('tablist');
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(onStateChange.mock.calls[0]?.[0].groups[0].active).toBe('b');
  });

  it('контекстное меню: «Переместить вправо» меняет порядок', async () => {
    const onStateChange = vi.fn();
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={oneGroup()}
        onStateChange={onStateChange}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600]}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('tab', { name: /Альфа/ }));
    const item = await screen.findByText('Переместить вправо');
    fireEvent.click(item);
    expect(onStateChange.mock.calls[0]?.[0].groups[0].tabs).toEqual(['b', 'a']);
    // aria-live объявляет результат (политика: не только визуальная линия).
    expect(screen.getByText(/перемещена: позиция 2/)).not.toBeNull();
    // Фокус возвращается на кнопку вкладки (а не на 1-px триггер Radix).
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('role')).toBe('tab');
      expect(document.activeElement?.textContent).toContain('Альфа');
    });
  });

  it('«Открыть рядом» идёт через коммит 50/50 (onSplitTab)', async () => {
    const onStateChange = vi.fn();
    const onSplitTab = vi.fn();
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={oneGroup()}
        onStateChange={onStateChange}
        onSplitTab={onSplitTab}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600]}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('tab', { name: /Альфа/ }));
    fireEvent.click(await screen.findByText('Открыть рядом'));
    expect(onSplitTab).toHaveBeenCalledTimes(1);
    expect(onSplitTab.mock.calls[0]?.[0].groups).toHaveLength(2);
    expect(onStateChange).not.toHaveBeenCalled();
  });

  it('меню: «Соединить области» собирает две группы в одну', async () => {
    const onStateChange = vi.fn();
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={twoGroups()}
        onStateChange={onStateChange}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[300, 300]}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('tab', { name: /Гамма/ }));
    fireEvent.click(await screen.findByText('Соединить области'));
    expect(onStateChange.mock.calls[0]?.[0].groups).toHaveLength(1);
    expect(onStateChange.mock.calls[0]?.[0].groups[0].tabs).toEqual(['a', 'b', 'c']);
  });

  it('derived-collapse: свёрнутая область показывает одну полосу с подсказкой', () => {
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={twoGroups()}
        onStateChange={vi.fn()}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600, 0]}
        collapsedGroupId="area-2"
      />,
    );
    expect(screen.getAllByRole('tablist')).toHaveLength(1);
    const hintText = screen.getByText(/Вторая область свёрнута/);
    expect(hintText).not.toBeNull();
    // Подсказка адаптивно сворачивается в компактный значок на узкой полосе (@container, #1968).
    expect(hintText.className).toContain('sr-only');
    expect(hintText.className).toContain('@min-[520px]:not-sr-only');
    expect(hintText.parentElement?.className).not.toContain('pointer-events-none');
    expect(hintText.parentElement?.getAttribute('title')).toContain('Вторая область свёрнута');
    // Все вкладки доступны в объединённой полосе.
    expect(screen.getByRole('tab', { name: /Гамма/ })).not.toBeNull();
  });

  it('меню на последней вкладке одной области не даёт скрыть/закрыть лишнее', async () => {
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={createCardTabsState([{ id: 'area-1', tabs: ['a'], active: 'a' }])}
        onStateChange={vi.fn()}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[600]}
        canHideTab={() => false}
      />,
    );
    fireEvent.contextMenu(screen.getByRole('tab', { name: /Альфа/ }));
    const left = await screen.findByText('Переместить влево');
    expect(left.closest('[data-disabled]')).not.toBeNull();
  });

  it('одна область занимает 100% ширины без переполнения при анимации боковых панелей (#1266)', () => {
    render(
      <CardTabAreas
        label="Вкладки"
        tabs={TABS}
        state={oneGroup()}
        onStateChange={vi.fn()}
        renderPanel={(id) => <div>{id}</div>}
        groupW={[900]}
      />,
    );
    const panels = screen.getAllByRole('tabpanel');
    expect(panels.length).toBeGreaterThan(0);
    for (const panel of panels) {
      expect(panel.style.width).toBe('100%');
      expect(panel.style.left).toBe('0px');
    }
  });

  it('две области пропорционально вписываются в текущую ширину рабочей зоны во время анимации (#1266)', () => {
    const spy = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(700);
    try {
      const { container } = render(
        <CardTabAreas
          label="Вкладки"
          tabs={TABS}
          state={twoGroups()}
          onStateChange={vi.fn()}
          renderPanel={(id) => <div>{id}</div>}
          // Имитируем кадр закрытия панели: solver уже вернул 1000, но контейнер ещё 700.
          groupW={[600, 400]}
        />,
      );
      const groups = [...container.querySelectorAll<HTMLElement>('[data-card-tab-group]')];
      expect(groups).toHaveLength(2);
      const w0 = Number.parseInt(groups[0]!.style.width, 10);
      const w1 = Number.parseInt(groups[1]!.style.width, 10);
      expect(w0).toBe(420);
      expect(w1).toBe(280);
      expect(w0 + w1).toBe(700);
    } finally {
      spy.mockRestore();
    }
  });

  it('при открытии и закрытии правой панели в чате левая область («О проекте») не меняет ширину (#2068)', () => {
    // Открытие правой панели: solver уже уменьшил правую колонку чата [360, 740] (sum=1100),
    // но во время анимации контейнер ещё 1400px — левая область остаётся 360px, весь остаток в чате.
    const spyOpen = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1400);
    try {
      const { container } = render(
        <CardTabAreas
          label="Вкладки"
          tabs={TABS}
          state={twoGroups()}
          onStateChange={vi.fn()}
          renderPanel={(id) => <div>{id}</div>}
          groupW={[360, 740]}
        />,
      );
      const groups = [...container.querySelectorAll<HTMLElement>('[data-card-tab-group]')];
      expect(Number.parseInt(groups[0]!.style.width, 10)).toBe(360);
      expect(Number.parseInt(groups[1]!.style.width, 10)).toBe(1040);
    } finally {
      spyOpen.mockRestore();
      cleanup();
    }

    // Закрытие правой панели: solver уже расширил чат [360, 1040] (sum=1400),
    // но контейнер ещё 1100px — левая область остаётся ровно 360px, чат плавно растёт с 740px.
    const spyClose = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1100);
    try {
      const { container } = render(
        <CardTabAreas
          label="Вкладки"
          tabs={TABS}
          state={twoGroups()}
          onStateChange={vi.fn()}
          renderPanel={(id) => <div>{id}</div>}
          groupW={[360, 1040]}
        />,
      );
      const groups = [...container.querySelectorAll<HTMLElement>('[data-card-tab-group]')];
      expect(Number.parseInt(groups[0]!.style.width, 10)).toBe(360);
      expect(Number.parseInt(groups[1]!.style.width, 10)).toBe(740);
    } finally {
      spyClose.mockRestore();
    }
  });

  it('округляет дробную ширину borderBoxSize (DPR 1.25 / zoom 110%) при dblclick по разделителю (#1917)', () => {
    const onGroupWidthsChange = vi.fn();
    const roCallbacks: ResizeObserverCallback[] = [];
    const origRO = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        roCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      render(
        <CardTabAreas
          label="Вкладки"
          tabs={TABS}
          state={twoGroups()}
          onStateChange={vi.fn()}
          onGroupWidthsChange={onGroupWidthsChange}
          renderPanel={(id) => <div>{id}</div>}
          groupW={[600, 600]}
        />,
      );
      // Имитируем дробную ширину контейнера при масштабе Windows 125% / zoom 110%.
      act(() => {
        for (const cb of roCallbacks) {
          cb([{ borderBoxSize: [{ inlineSize: 1200.8, blockSize: 600 }] } as never], {} as never);
        }
      });
      const sep = screen.getByRole('separator');
      fireEvent.doubleClick(sep);
      expect(onGroupWidthsChange).toHaveBeenCalledTimes(1);
      const committed = onGroupWidthsChange.mock.calls[0]?.[0] as number[];
      expect(committed).toEqual([601, 600]);
      expect(committed.every((value) => Number.isInteger(value))).toBe(true);
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });
});
