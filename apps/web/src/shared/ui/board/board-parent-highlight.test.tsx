// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskListItem } from '@nodus/contracts';

import { BoardParentHighlightProvider } from './board-parent-highlight.js';
import { BoardTaskCard } from './board-task-card.js';

/** Тесты визуализации связи «Подзадача → Родительская задача» (#1901):
 *  задержка намеренности 320 мс, подсветка видимого родителя с приглушением чужих карточек,
 *  тултип без затемнения для скрытого родителя и открытие родителя по клику. */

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
  it('включает подсветку видимого родителя только после задержки 320 мс и снимает при уходе курсора', () => {
    const parent = makeTask('t-parent', 100, { title: 'Родительская задача' });
    const child = makeTask('t-child', 101, {
      parentId: 't-parent',
      parentNumber: 100,
      parentTitle: 'Родительская задача',
      parentStageName: 'В работе',
    });
    const other = makeTask('t-other', 102, { title: 'Посторонняя задача' });
    const onOpenCard = vi.fn();
    const onOpenTask = vi.fn();

    const { container } = render(
      <BoardParentHighlightProvider items={[parent, child, other]} onOpenTask={onOpenTask}>
        <div data-board-col-scroll="">
          {[parent, child, other].map((task) => (
            <BoardTaskCard key={task.id} task={task} isVisible={() => true} onOpen={onOpenCard} />
          ))}
        </div>
      </BoardParentHighlightProvider>,
    );

    const scroller = container.querySelector('[data-board-col-scroll]')!;
    mockRect(scroller, { top: 0, bottom: 600, height: 600 });
    const parentCard = container.querySelector('[data-board-card-id="t-parent"]')!;
    const otherCard = container.querySelector('[data-board-card-id="t-other"]')!;
    mockRect(parentCard, { top: 20, bottom: 140, height: 120 });

    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.pointerEnter(trigger);

    // До истечения 320 мс интерфейс не прыгает и не тускнеет.
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();
    expect(otherCard.className).not.toContain('opacity-40');

    // После 320 мс родитель подсвечен движущейся тенью, а посторонняя карточка приглушена.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(parentCard.getAttribute('data-parent-highlighted')).toBe('true');
    expect(parentCard.querySelector('.card-parent-shadow-wave')).not.toBeNull();
    expect(otherCard.className).toContain('opacity-40');

    // Уход курсора сразу возвращает доску в обычное состояние.
    fireEvent.pointerLeave(trigger);
    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();
    expect(otherCard.className).not.toContain('opacity-40');
  });

  it('не включает подсветку при быстром пролёте курсора (< 320 мс)', () => {
    const parent = makeTask('t-parent', 100);
    const child = makeTask('t-child', 101, { parentId: 't-parent', parentNumber: 100 });

    const { container } = render(
      <BoardParentHighlightProvider items={[parent, child]}>
        <BoardTaskCard task={parent} isVisible={() => true} onOpen={vi.fn()} />
        <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
      </BoardParentHighlightProvider>,
    );

    const parentCard = container.querySelector('[data-board-card-id="t-parent"]')!;
    mockRect(parentCard, { top: 10, bottom: 130, height: 120 });

    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    fireEvent.pointerLeave(trigger);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(parentCard.getAttribute('data-parent-highlighted')).toBeNull();
  });

  it('не приглушает доску, когда родитель вне экрана (за скроллом или отсутствует на доске)', () => {
    const child = makeTask('t-child', 201, {
      parentId: 't-missing-parent',
      parentNumber: 200,
      parentTitle: 'Скрытый фильтром родитель',
      parentStageName: 'Завершена',
    });
    const other = makeTask('t-other', 202);

    const { container } = render(
      <BoardParentHighlightProvider items={[child, other]}>
        <BoardTaskCard task={child} isVisible={() => true} onOpen={vi.fn()} />
        <BoardTaskCard task={other} isVisible={() => true} onOpen={vi.fn()} />
      </BoardParentHighlightProvider>,
    );

    const otherCard = container.querySelector('[data-board-card-id="t-other"]')!;
    const trigger = container.querySelector('[data-subtask-parent-trigger]')!;
    fireEvent.pointerEnter(trigger);
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(otherCard.className).not.toContain('opacity-40');
    expect(container.querySelector('.card-parent-shadow-wave')).toBeNull();
  });

  it('клик и нажатие Enter по плашке подзадачи всегда открывают карточку родителя и не всплывают в клик по самой подзадаче', () => {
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
