// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import { BoardParentHighlightProvider } from './board-parent-highlight.js';
import { BoardTaskCard } from './board-task-card.js';

/** Тесты визуализации связи «Подзадача → Родительская задача» (#1901):
 *  - задержка намеренности 320 мс и CSS-атрибут `data-board-parent-highlight="active"`;
 *  - проверка вертикального и горизонтального скролла (`[data-board-scroller]`);
 *  - изоляция двух одновременно смонтированных досок (`rootRef`);
 *  - сброс подсветки на `scroll`, `pointerdown` и `Escape`;
 *  - сохранение `React.memo` посторонних карточек при hover и обновлении `items`. */

const USER = { id: 'u-1', displayName: 'Ночная А.', avatarUrl: null };

function makeTask(id: string, number: number, extra: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id,
    number,
    title: `Задача ${number}`,
    type: {
      id: 'type-1',
      code: 'std',
      name: 'Стандартный',
      category: 'task',
      icon: 'square-check',
      color: 'teal',
    },
    stage: {
      id: 'stage-1',
      name: 'В работе',
      order: 1,
      systemState: 'active',
      color: 'info',
      outcome: null,
    },
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: USER,
    assignee: USER,
    participants: [],
    observers: [],
    project: null,
    parentId: null,
    parentNumber: null,
    parentTitle: null,
    parentStageName: null,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    attachmentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-12-25T12:00:00.000Z',
    ...extra,
  };
}

function mockRect(el: Element, rect: Partial<DOMRect>) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    top: 0,
    left: 0,
    right: 260,
    bottom: 120,
    width: 260,
    height: 120,
    x: 0,
    y: 0,
    toJSON: () => ({}),
    ...rect,
  } as DOMRect);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('BoardParentHighlightProvider & SubtaskParentTrigger (#1901)', () => {
  it('включает подсветку видимого родителя после 320 мс и сбрасывает на pointerLeave, scroll и Escape', () => {
    const parent = makeTask('t-parent', 100, { title: 'Родительская задача' });
    const child = makeTask('t-child', 101, {
      parentId: 't-parent',
      parentNumber: 100,
      parentTitle: 'Родительская задача',
      parentStageName: 'В работе',
    });
    const other = makeTask('t-other', 102, { title: 'Посторонняя задача' });
    const otherVisibleSpy = vi.fn(() => true);

    const { container } = render(
      <BoardParentHighlightProvider items={[parent, child, other]} onOpenTask={vi.fn()}>
        <div data-board-scroller="">
          <div data-board-col-scroll="">
            <BoardTaskCard task={parent} isVisible={() => true} onOpen={vi.fn()} />
            <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
            <BoardTaskCard task={other} isVisible={otherVisibleSpy} onOpen={vi.fn()} />
          </div>
        </div>
      </BoardParentHighlightProvider>,
    );

    const boardScroller = container.querySelector('[data-board-scroller]')!;
    mockRect(boardScroller, { left: 0, right: 900, width: 900, top: 0, bottom: 600, height: 600 });
    const colScroller = container.querySelector('[data-board-col-scroll]')!;
    mockRect(colScroller, { left: 0, right: 300, width: 300, top: 0, bottom: 600, height: 600 });
    const parentCard = container.querySelector('[data-board-card-id="t-parent"]')!;
    const childCard = container.querySelector('[data-board-card-id="t-child"]')!;
    mockRect(parentCard, { left: 10, right: 270, width: 260, top: 20, bottom: 140, height: 120 });

    const root = container.firstElementChild as HTMLElement;
    const otherCallsBeforeHover = otherVisibleSpy.mock.calls.length;
    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.pointerEnter(trigger);

    // До 320 мс подсветка не включается.
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();

    // После 320 мс родитель и подзадача отмечены, контейнер активирован, а посторонняя карточка НЕ перерендерилась!
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(root.getAttribute('data-board-parent-highlight')).toBe('active');
    expect(parentCard.getAttribute('data-parent-highlighted')).toBe('true');
    expect(childCard.getAttribute('data-subtask-source')).toBe('true');
    expect(parentCard.querySelector('.card-parent-shadow-wave')).not.toBeNull();
    expect(otherVisibleSpy.mock.calls.length).toBe(otherCallsBeforeHover);

    // Уход курсора (`pointerLeave`) сразу снимает подсветку.
    fireEvent.pointerLeave(trigger);
    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();

    // Повторное наведение и сброс прокруткой, даже без pointerLeave.
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(root.getAttribute('data-board-parent-highlight')).toBe('active');
    fireEvent.scroll(window);
    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();

    // Повторное наведение и сброс по Escape.
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(root.getAttribute('data-board-parent-highlight')).toBe('active');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();
  });

  it('не включает подсветку при быстром пролёте курсора (pointerLeave раньше 320 мс)', () => {
    const parent = makeTask('t-parent', 100);
    const child = makeTask('t-child', 101, { parentId: 't-parent', parentNumber: 100 });

    const { container } = render(
      <BoardParentHighlightProvider items={[parent, child]}>
        <BoardTaskCard task={parent} isVisible={() => true} onOpen={vi.fn()} />
        <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
      </BoardParentHighlightProvider>,
    );

    const parentCard = container.querySelector('[data-board-card-id="t-parent"]')!;
    mockRect(parentCard, { left: 10, right: 270, width: 260, top: 20, bottom: 140, height: 120 });

    const root = container.firstElementChild as HTMLElement;
    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    fireEvent.pointerLeave(trigger);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();
  });

  it('не считает родителя видимым, если его колонка уехала за правый край горизонтального [data-board-scroller]', () => {
    const parent = makeTask('t-parent', 100);
    const child = makeTask('t-child', 101, { parentId: 't-parent', parentNumber: 100 });

    const { container } = render(
      <BoardParentHighlightProvider items={[parent, child]}>
        <div data-board-scroller="">
          <div data-board-col-scroll="">
            <BoardTaskCard task={parent} isVisible={() => true} onOpen={vi.fn()} />
            <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
          </div>
        </div>
      </BoardParentHighlightProvider>,
    );

    const boardScroller = container.querySelector('[data-board-scroller]')!;
    mockRect(boardScroller, { left: 0, right: 800, width: 800, top: 0, bottom: 600, height: 600 });
    const colScroller = container.querySelector('[data-board-col-scroll]')!;
    mockRect(colScroller, { left: 950, right: 1210, width: 260, top: 0, bottom: 600, height: 600 });
    const parentCard = container.querySelector('[data-board-card-id="t-parent"]')!;
    // Родитель сверху своей колонки, но колонка за правым краем горизонтального скроллера.
    mockRect(parentCard, { left: 960, right: 1200, width: 240, top: 20, bottom: 140, height: 120 });

    const root = container.firstElementChild as HTMLElement;
    fireEvent.pointerEnter(container.querySelector('[data-subtask-parent-trigger]')!);
    act(() => {
      vi.advanceTimersByTime(400);
    });

    expect(root.getAttribute('data-board-parent-highlight')).toBeNull();
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();
  });

  it('изолирует две одновременно смонтированные доски (TaskKanban в фоне и ProjectKanban в слайдере)', () => {
    const parent = makeTask('t-parent', 200);
    const child = makeTask('t-child', 201, { parentId: 't-parent', parentNumber: 200 });
    const onOpenBackground = vi.fn();
    const onOpenModal = vi.fn();

    const { container } = render(
      <>
        <div data-testid="bg-board">
          <BoardParentHighlightProvider items={[parent]} onOpenTask={onOpenBackground}>
            <BoardTaskCard task={parent} isVisible={() => true} onOpen={vi.fn()} />
          </BoardParentHighlightProvider>
        </div>
        <div data-testid="modal-board">
          <BoardParentHighlightProvider items={[child]} onOpenTask={onOpenModal}>
            <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
          </BoardParentHighlightProvider>
        </div>
      </>,
    );

    const bgParent = container.querySelector(
      '[data-testid="bg-board"] [data-board-card-id="t-parent"]',
    )!;
    mockRect(bgParent, { left: 10, right: 270, width: 260, top: 20, bottom: 140, height: 120 });
    const modalTrigger = container.querySelector(
      '[data-testid="modal-board"] [data-subtask-parent-trigger]',
    )!;
    mockRect(modalTrigger, { left: 500, right: 620, width: 120, top: 80, bottom: 100, height: 20 });

    // Ховер в слайдере НЕ находит и НЕ подсвечивает родителя из фоновой доски.
    fireEvent.pointerEnter(modalTrigger);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(bgParent.getAttribute('data-parent-highlighted')).toBeNull();

    // Клик в слайдере открывает родителя через onOpenModal с rect самого триггера, а не фоновой карточки.
    fireEvent.click(modalTrigger);
    expect(onOpenModal).toHaveBeenCalledTimes(1);
    expect(onOpenModal.mock.calls[0]![0]).toBe('t-parent');
    expect((onOpenModal.mock.calls[0]![1] as DOMRect).left).toBe(500);
    expect(onOpenBackground).not.toHaveBeenCalled();
  });

  it('смена массива items в провайдере не пробивает React.memo у неизменившейся карточки', () => {
    const taskA = makeTask('t-a', 1);
    const taskB = makeTask('t-b', 2);
    const isVisibleA = vi.fn(() => true);
    const onOpen = vi.fn();

    const { rerender } = render(
      <BoardParentHighlightProvider items={[taskA, taskB]} onOpenTask={vi.fn()}>
        <BoardTaskCard task={taskA} isVisible={isVisibleA} onOpen={onOpen} />
      </BoardParentHighlightProvider>,
    );
    const initialCalls = isVisibleA.mock.calls.length;

    // Обновили соседнюю задачу `taskB` и передали новый массив `items` + новый `onOpenTask`.
    rerender(
      <BoardParentHighlightProvider
        items={[taskA, makeTask('t-b', 2, { title: 'Обновлено' })]}
        onOpenTask={() => {}}
      >
        <BoardTaskCard task={taskA} isVisible={isVisibleA} onOpen={onOpen} />
      </BoardParentHighlightProvider>,
    );

    expect(isVisibleA.mock.calls.length).toBe(initialCalls);
  });

  it('клик и Enter по плашке подзадачи открывают родителя без всплытия на саму карточку', () => {
    const child = makeTask('t-child', 301, { parentId: 't-parent', parentNumber: 300 });
    const onOpenCard = vi.fn();
    const onOpenTask = vi.fn();

    const { container } = render(
      <BoardParentHighlightProvider items={[child]} onOpenTask={onOpenTask}>
        <BoardTaskCard task={child} isVisible={() => true} onOpen={onOpenCard} />
      </BoardParentHighlightProvider>,
    );

    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.click(trigger);
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    expect(onOpenTask.mock.calls[0]![0]).toBe('t-parent');
    expect(onOpenCard).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onOpenTask).toHaveBeenCalledTimes(2);
    expect(onOpenCard).not.toHaveBeenCalled();
    expect(screen.getByText(/300/)).toBeTruthy();
  });
});
