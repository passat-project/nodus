// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DepartmentNode } from '@nodus/contracts';

import type { DepartmentCardStats } from '../lib/department-card-stats.js';
import { DivisionsView } from './divisions-view.js';

/** Тесты колоночной гребёнки, drag-and-drop за ручку и стабильной высоты карточек (#1483). */

vi.mock('../lib/use-tree-edges.js', () => ({
  useTreeEdges: () => ({ segments: [], ports: [], routes: [], portRadius: 3 }),
}));

function dept(
  id: string,
  name: string,
  parentId: string | null,
  children: DepartmentNode[] = [],
  overrides: Partial<DepartmentNode> = {},
): DepartmentNode {
  return {
    id,
    name,
    kind: 'management',
    parentId,
    headId: null,
    deputyIds: [],
    sortOrder: 0,
    layoutColumn: null,
    isActive: true,
    headName: null,
    deputies: [],
    memberCount: 1,
    children,
    ...overrides,
  };
}

function mockRect(element: HTMLElement, left: number, top: number, width = 288, height = 240) {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left,
    right: left + width,
    top,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect);
}

function mountView(overrides: Partial<Parameters<typeof DivisionsView>[0]> = {}) {
  const props = {
    roots: [] as DepartmentNode[],
    selectedId: 'main' as string | null,
    mainId: 'main',
    myDepartmentId: null as string | null,
    focus: null,
    canManage: true,
    statsById: new Map<string, DepartmentCardStats>(),
    onSelect: vi.fn(),
    onCreateChild: vi.fn(),
    onReorder: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<DivisionsView {...props} />) };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('DivisionsView: колоночная гребёнка и drag-and-drop (#1483)', () => {
  it('7+ детей раскладываются в колонки гребёнки, а раскрытый потомок рисуется ниже гребёнки', () => {
    const roots = [
      dept('main', 'ПассатПроект', null, [
        dept('proj', 'Проектное', 'main', [
          dept('g0', 'Группа 0', 'proj', [dept('sub-g0', 'Сектор 0', 'g0')]),
          dept('g1', 'Группа 1', 'proj'),
          dept('g2', 'Группа 2', 'proj'),
          dept('g3', 'Группа 3', 'proj'),
          dept('g4', 'Группа 4', 'proj'),
          dept('g5', 'Группа 5', 'proj'),
          dept('g6', 'Группа 6', 'proj'),
        ]),
      ]),
    ];

    mountView({ roots, selectedId: 'g0' });

    const comb = document.querySelector('[data-structure-children="proj"]');
    expect(comb?.getAttribute('data-structure-layout')).toBe('comb');
    expect(document.querySelectorAll('[data-structure-comb-col]')).toHaveLength(2);
    expect(document.querySelector('[data-structure-comb-expanded="g0"]')).toBeTruthy();
    expect(screen.getByText('Сектор 0')).toBeTruthy();
  });

  it('ручка перетаскивания видна только админу и перетаскивание в строке вызывает onReorder', () => {
    const roots = [
      dept('main', 'ПассатПроект', null, [
        dept('a', 'Отдел А', 'main', [], { sortOrder: 0 }),
        dept('b', 'Отдел Б', 'main', [], { sortOrder: 1 }),
      ]),
    ];
    const onReorder = vi.fn();

    const readOnly = mountView({ roots, canManage: false, onReorder });
    expect(document.querySelector('[data-drag-handle]')).toBeNull();
    readOnly.unmount();

    mountView({ roots, canManage: true, onReorder });
    expect(document.querySelector('[data-drag-handle="main"]')).toBeNull();
    const handleB = document.querySelector('[data-drag-handle="b"]') as HTMLElement;
    expect(handleB).toBeTruthy();

    mockRect(document.querySelector('[data-tree-node="a"]') as HTMLElement, 100, 300);
    mockRect(document.querySelector('[data-tree-node="b"]') as HTMLElement, 404, 300);

    fireEvent.pointerDown(handleB, { button: 0, pointerId: 7, clientX: 500, clientY: 320 });
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 120, clientY: 320 });
    expect(document.querySelector('[data-structure-drag-ghost]')).toBeTruthy();
    expect(document.querySelector('[data-drop-indicator="row"]')).toBeTruthy();
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 120, clientY: 320 });

    expect(onReorder).toHaveBeenCalledWith('main', [
      { id: 'b', sortOrder: 0, layoutColumn: null },
      { id: 'a', sortOrder: 1, layoutColumn: null },
    ]);
  });

  it('перетаскивание в гребёнке переносит карточку в соседнюю колонку и в новую колонку справа', () => {
    const roots = [
      dept('main', 'ПассатПроект', null, [
        dept('proj', 'Проектное', 'main', [
          dept('g0', 'ГИП 1', 'proj', [], { sortOrder: 0, layoutColumn: 0 }),
          dept('g1', 'ГИП 2', 'proj', [], { sortOrder: 1, layoutColumn: 0 }),
          dept('g2', 'Сети 1', 'proj', [], { sortOrder: 2, layoutColumn: 1 }),
          dept('g3', 'Сети 2', 'proj', [], { sortOrder: 3, layoutColumn: 1 }),
        ]),
      ]),
    ];
    const onReorder = vi.fn();
    mountView({ roots, selectedId: 'proj', onReorder });

    mockRect(document.querySelector('[data-tree-node="g0"]') as HTMLElement, 100, 400);
    mockRect(document.querySelector('[data-tree-node="g1"]') as HTMLElement, 100, 660);
    mockRect(document.querySelector('[data-tree-node="g2"]') as HTMLElement, 440, 400);
    mockRect(document.querySelector('[data-tree-node="g3"]') as HTMLElement, 440, 660);

    const handleG1 = document.querySelector('[data-drag-handle="g1"]') as HTMLElement;
    fireEvent.pointerDown(handleG1, { button: 0, pointerId: 11, clientX: 200, clientY: 700 });
    // Перенос правее последней колонки (right = 728 → 820) открывает новую колонку вне flex-потока.
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 820, clientY: 450 });
    const newColSlot = document.querySelector('[data-drop-new-column]') as HTMLElement;
    expect(newColSlot).toBeTruthy();
    expect(newColSlot.className).toContain('absolute');
    fireEvent.pointerUp(window, { pointerId: 11, clientX: 820, clientY: 450 });

    expect(onReorder).toHaveBeenCalledWith('proj', [
      { id: 'g0', sortOrder: 0, layoutColumn: 0 },
      { id: 'g2', sortOrder: 1, layoutColumn: 1 },
      { id: 'g3', sortOrder: 2, layoutColumn: 1 },
      { id: 'g1', sortOrder: 3, layoutColumn: 2 },
    ]);
  });

  it('Escape во время перетаскивания отменяет драг без вызова onReorder', () => {
    const roots = [
      dept('main', 'ПассатПроект', null, [
        dept('a', 'Отдел А', 'main', [], { sortOrder: 0 }),
        dept('b', 'Отдел Б', 'main', [], { sortOrder: 1 }),
      ]),
    ];
    const onReorder = vi.fn();
    mountView({ roots, canManage: true, onReorder });

    const handleB = document.querySelector('[data-drag-handle="b"]') as HTMLElement;
    fireEvent.pointerDown(handleB, { button: 0, pointerId: 9, clientX: 500, clientY: 320 });
    fireEvent.pointerMove(window, { pointerId: 9, clientX: 120, clientY: 320 });
    expect(document.querySelector('[data-structure-drag-ghost]')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('[data-structure-drag-ghost]')).toBeNull();
    fireEvent.pointerUp(window, { pointerId: 9, clientX: 120, clientY: 320 });
    expect(onReorder).not.toHaveBeenCalled();

    // Потеря фокуса окна (Alt+Tab / увод курсора) также чисто отменяет драг без залипания.
    fireEvent.pointerDown(handleB, { button: 0, pointerId: 10, clientX: 500, clientY: 320 });
    fireEvent.pointerMove(window, { pointerId: 10, clientX: 120, clientY: 320 });
    expect(document.querySelector('[data-structure-drag-ghost]')).toBeTruthy();
    fireEvent.blur(window);
    expect(document.querySelector('[data-structure-drag-ghost]')).toBeNull();

    // При смещении карточек (resize/панорама) во время активного драга кэш DropRect переснимается.
    mockRect(document.querySelector('[data-tree-node="a"]') as HTMLElement, 100, 300);
    mockRect(document.querySelector('[data-tree-node="b"]') as HTMLElement, 404, 300);
    fireEvent.pointerDown(handleB, { button: 0, pointerId: 12, clientX: 500, clientY: 320 });
    fireEvent.pointerMove(window, { pointerId: 12, clientX: 480, clientY: 320 });
    // Полотно сдвинулось вправо на +400 px → теперь точка 480 лежит левее середины карточки 'a' (644).
    mockRect(document.querySelector('[data-tree-node="a"]') as HTMLElement, 500, 300);
    mockRect(document.querySelector('[data-tree-node="b"]') as HTMLElement, 804, 300);
    fireEvent(window, new Event('resize'));
    fireEvent.pointerUp(window, { pointerId: 12, clientX: 480, clientY: 320 });
    expect(onReorder).toHaveBeenCalledWith('main', [
      { id: 'b', sortOrder: 0, layoutColumn: null },
      { id: 'a', sortOrder: 1, layoutColumn: null },
    ]);
  });

  it('раскрытие и сворачивание веток не меняют измеренную высоту карточки компании (с учётом свёрнутых узлов)', () => {
    const origClient = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const origOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight');
    // Имитируем реальный DOM: длинное название свёрнутого отдела 'long' даёт 48px и карточку 252px.
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.structureField === 'name') {
          return (this.textContent?.length ?? 0) > 25 ? 48 : 24;
        }
        if (this.dataset.structureField === 'head') return 42;
        return 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        if (this.dataset.treeNode) return this.dataset.treeNode === 'long' ? 252 : 220;
        return 0;
      },
    });

    try {
      const roots = [
        dept('main', 'ПассатПроект', null, [
          dept('admin', 'Администрация', 'main'),
          dept('proj', 'Проектное', 'main', [
            dept('long', 'Группа учёта, архива и выпуска документации', 'proj'),
          ]),
        ]),
      ];
      const view = mountView({ roots, selectedId: 'main' });
      const rootEl = document.querySelector('[data-structure-root]') as HTMLElement;
      // Ещё ДО раскрытия «Проектного» свёрнутый узел 'long' уже измерен через probe.
      expect(rootEl.style.getPropertyValue('--structure-name-min-h')).toBe('48px');
      expect((document.querySelector('[data-tree-node="main"]') as HTMLElement).style.height).toBe(
        '252px',
      );

      // Раскрываем «Проектное», затем переходим на «Администрацию» — высота не скачет.
      view.rerender(<DivisionsView {...view.props} roots={roots} selectedId="proj" />);
      expect(rootEl.style.getPropertyValue('--structure-name-min-h')).toBe('48px');
      expect((document.querySelector('[data-tree-node="main"]') as HTMLElement).style.height).toBe(
        '252px',
      );

      view.rerender(<DivisionsView {...view.props} roots={roots} selectedId="admin" />);
      expect(rootEl.style.getPropertyValue('--structure-name-min-h')).toBe('48px');
      expect((document.querySelector('[data-tree-node="main"]') as HTMLElement).style.height).toBe(
        '252px',
      );
    } finally {
      if (origClient) Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClient);
      else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
      if (origOffset) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', origOffset);
      else delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
    }
  });
});
