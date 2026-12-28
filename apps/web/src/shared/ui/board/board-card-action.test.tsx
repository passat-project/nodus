// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type TaskListItem } from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

import { BoardTaskCard } from './board-task-card.js';

/**
 * Тесты встроенной главной кнопки-действия и бейджа статуса на `BoardTaskCard`
 * (#438): вынесено из `board-task-card.test.tsx` по лимиту строк (I5).
 */

afterEach(cleanup);

function taskOf(extra: Partial<TaskListItem> = {}): TaskListItem {
  return {
    id: '20000000-0000-4000-8000-000000000001',
    number: 1,
    title: 'Проверить чертёж',
    type: {
      id: '20000000-0000-4000-8000-000000000900',
      code: 'task',
      name: 'Задача',
      category: 'task',
      icon: 'square-check',
      color: 'info',
    },
    stage: {
      id: '20000000-0000-4000-8000-000000000010',
      name: 'На согласовании',
      order: 0,
      systemState: 'backlog',
      color: 'warning',
      outcome: null,
    },
    personalStageId: null,
    priority: 'normal',
    deadline: null,
    creator: {
      id: '30000000-0000-4000-8000-000000000001',
      displayName: 'А. Смирнов',
      avatarUrl: null,
    },
    assignee: null,
    participants: [],
    project: null,
    parentId: null,
    nodeId: null,
    spentMinutes: 0,
    plannedMinutes: null,
    commentsCount: 0,
    checklistDone: 0,
    checklistTotal: 0,
    source: 'manual',
    customFields: {},
    updatedAt: '2026-09-01T10:00:00.000Z',
    ...extra,
  };
}

const primary = (extra: Partial<NonNullable<TaskListItem['primaryAction']>> = {}) => ({
  kind: 'transition' as const,
  id: '41000000-0000-4000-8000-000000000001',
  name: 'Взять в работу',
  needsForm: false,
  blocked: false,
  blockedReason: null,
  ...extra,
});

describe('BoardTaskCard: встроенная кнопка-действие и бейдж статуса (#438)', () => {
  it('мгновенная кнопка требует двухшагового подтверждения и не открывает карточку', () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onRunPrimaryAction = vi.fn();
      const task = taskOf({ primaryAction: primary() });
      render(
        <TooltipProvider>
          <BoardTaskCard
            task={task}
            isVisible={() => true}
            onOpen={onOpen}
            onRunPrimaryAction={onRunPrimaryAction}
          />
        </TooltipProvider>,
      );

      // Первый клик переводит кнопку в режим подтверждения, действие ещё не вызвано.
      fireEvent.click(screen.getByRole('button', { name: 'Взять в работу' }), { detail: 1 });
      expect(onRunPrimaryAction).not.toHaveBeenCalled();
      expect(onOpen).not.toHaveBeenCalled();

      // Кнопка отмены возвращает исходное состояние.
      fireEvent.click(screen.getByRole('button', { name: ui.tasks.cancelAction }));
      expect(screen.getByRole('button', { name: 'Взять в работу' })).toBeTruthy();

      // Второй цикл: первый клик → пауза grace-period → осознанное «Подтвердить?» выполняет переход.
      fireEvent.click(screen.getByRole('button', { name: 'Взять в работу' }), { detail: 1 });
      vi.advanceTimersByTime(350);
      fireEvent.click(screen.getByRole('button', { name: ui.tasks.confirmAction }), { detail: 1 });
      expect(onRunPrimaryAction).toHaveBeenCalledTimes(1);
      expect(onRunPrimaryAction).toHaveBeenCalledWith(task);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('двойной клик по мгновенной кнопке останавливается на «Подтвердить?» и не выполняет переход (#1969)', () => {
    vi.useFakeTimers();
    try {
      const onOpen = vi.fn();
      const onRunPrimaryAction = vi.fn();
      const task = taskOf({ primaryAction: primary() });
      render(
        <TooltipProvider>
          <BoardTaskCard
            task={task}
            isVisible={() => true}
            onOpen={onOpen}
            onRunPrimaryAction={onRunPrimaryAction}
          />
        </TooltipProvider>,
      );

      // Первый клик двойного клика переводит кнопку в режим подтверждения.
      fireEvent.click(screen.getByRole('button', { name: 'Взять в работу' }), { detail: 1 });
      const confirmBtn = screen.getByRole('button', { name: ui.tasks.confirmAction });
      // Второй клик двойного клика (сразу и с detail: 2) игнорируется.
      vi.advanceTimersByTime(60);
      fireEvent.click(confirmBtn, { detail: 2 });
      expect(onRunPrimaryAction).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: ui.tasks.confirmAction })).toBeTruthy();

      // Даже одиночный клик в пределах grace-period (< 300 мс) не срабатывает.
      vi.advanceTimersByTime(100);
      fireEvent.click(confirmBtn, { detail: 1 });
      expect(onRunPrimaryAction).not.toHaveBeenCalled();

      // После grace-period осознанный клик выполняет переход ровно 1 раз.
      vi.advanceTimersByTime(200);
      fireEvent.click(confirmBtn, { detail: 1 });
      expect(onRunPrimaryAction).toHaveBeenCalledTimes(1);
      expect(onOpen).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('кнопка с окном перехода (needsForm) срабатывает с 1 клика; showStageBadge показывает статус', () => {
    const onRunPrimaryAction = vi.fn();
    const task = taskOf({ primaryAction: primary({ needsForm: true, name: 'Отклонить' }) });
    render(
      <TooltipProvider>
        <BoardTaskCard
          task={task}
          isVisible={() => true}
          showStageBadge
          onOpen={vi.fn()}
          onRunPrimaryAction={onRunPrimaryAction}
        />
      </TooltipProvider>,
    );

    expect(screen.getByText(task.stage.name)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Отклонить' }));
    expect(onRunPrimaryAction).toHaveBeenCalledTimes(1);
  });

  it('при blocked: true показывает замочек справа без нативного title (причина — в Tooltip); при pending — disabled', () => {
    const task = taskOf({
      primaryAction: primary({
        name: 'Согласовать',
        blocked: true,
        blockedReason: 'Заполните поле «Бюджет»',
        toStageState: 'closed',
        toStageOutcome: 'success',
      }),
    });
    const { rerender } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={task}
          isVisible={() => true}
          onOpen={vi.fn()}
          onRunPrimaryAction={vi.fn()}
        />
      </TooltipProvider>,
    );
    const blockedBtn = screen.getByRole('button', { name: 'Согласовать' }) as HTMLButtonElement;
    expect(blockedBtn.getAttribute('title')).toBeNull();
    expect(blockedBtn.querySelector('[data-card-primary-lock]')).toBeTruthy();
    expect(blockedBtn.className).toContain('text-muted-foreground');

    rerender(
      <TooltipProvider>
        <BoardTaskCard
          task={task}
          isVisible={() => true}
          onOpen={vi.fn()}
          onRunPrimaryAction={vi.fn()}
          primaryActionPending
        />
      </TooltipProvider>,
    );
    expect(
      (screen.getByRole('button', { name: 'Согласовать' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('при hasMore: true и renderMoreActions рендерит split-кнопку и скрывает стрелочку в режиме подтверждения', () => {
    const onOpen = vi.fn();
    const taskWithMore = taskOf({ primaryAction: primary({ hasMore: true }) });
    const renderMore = () => (
      <button type="button" aria-label={ui.tasks.moreActions}>
        ▾
      </button>
    );

    const { rerender } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={taskWithMore}
          isVisible={() => true}
          onOpen={onOpen}
          onRunPrimaryAction={vi.fn()}
          renderMoreActions={renderMore}
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole('button', { name: ui.tasks.moreActions })).toBeTruthy();

    // В режиме 2-шагового подтверждения правая стрелочка скрывается, чтобы не мешать [Подтвердить?] [✕].
    fireEvent.click(screen.getByRole('button', { name: 'Взять в работу' }));
    expect(screen.queryByRole('button', { name: ui.tasks.moreActions })).toBeNull();
    expect(onOpen).not.toHaveBeenCalled();

    // Без hasMore правая стрелочка не рендерится.
    rerender(
      <TooltipProvider>
        <BoardTaskCard
          task={taskOf({ primaryAction: primary({ hasMore: false }) })}
          isVisible={() => true}
          onOpen={onOpen}
          onRunPrimaryAction={vi.fn()}
          renderMoreActions={renderMore}
        />
      </TooltipProvider>,
    );
    expect(screen.queryByRole('button', { name: ui.tasks.moreActions })).toBeNull();
  });

  it('коллективная кнопка (press): показывает PressRing и прогресс для canSubmit, myState=pressed и ожидания (#1360)', () => {
    const onRunPrimaryAction = vi.fn();
    const submitTask = taskOf({
      primaryAction: primary({
        kind: 'press',
        name: 'Завершить',
        needsForm: true,
        press: { pressed: 1, total: 3, canSubmit: true, myState: 'waiting' },
      }),
    });

    const { rerender } = render(
      <TooltipProvider>
        <BoardTaskCard
          task={submitTask}
          isVisible={() => true}
          onOpen={vi.fn()}
          onRunPrimaryAction={onRunPrimaryAction}
        />
      </TooltipProvider>,
    );
    const submitBtn = document.querySelector('[data-card-primary-action]') as HTMLButtonElement;
    expect(submitBtn.getAttribute('data-card-primary-press-state')).toBe('submit');
    expect(submitBtn.textContent).toContain('Завершить');
    expect(submitBtn.textContent).toContain('1/3');
    expect(submitBtn.querySelector('svg circle')).toBeTruthy();
    // Клик сразу вызывает onRun (открытие карточки) без 2-шагового подтверждения.
    fireEvent.click(submitBtn);
    expect(onRunPrimaryAction).toHaveBeenCalledTimes(1);

    // Пользователь уже проголосовал и ждёт остальных.
    const pressedTask = taskOf({
      primaryAction: primary({
        kind: 'press',
        name: 'Завершить',
        needsForm: true,
        press: { pressed: 1, total: 3, canSubmit: false, myState: 'pressed' },
      }),
    });
    rerender(
      <TooltipProvider>
        <BoardTaskCard
          task={pressedTask}
          isVisible={() => true}
          onOpen={vi.fn()}
          onRunPrimaryAction={onRunPrimaryAction}
        />
      </TooltipProvider>,
    );
    const pressedBtn = document.querySelector('[data-card-primary-action]') as HTMLButtonElement;
    expect(pressedBtn.getAttribute('data-card-primary-press-state')).toBe('pressed');
    expect(pressedBtn.textContent).toContain(ui.tasks.press.kanbanPressed);
    expect(pressedBtn.textContent).toContain('1/3');
    expect(pressedBtn.className).toContain('text-success');
    fireEvent.click(pressedBtn);
    expect(onRunPrimaryAction).toHaveBeenCalledTimes(2);

    // Ожидание очереди или зритель (не нажал, сейчас не его ход).
    const waitingTask = taskOf({
      primaryAction: primary({
        kind: 'press',
        name: 'Завершить',
        needsForm: true,
        press: { pressed: 2, total: 3, canSubmit: false, myState: 'waiting' },
      }),
    });
    rerender(
      <TooltipProvider>
        <BoardTaskCard
          task={waitingTask}
          isVisible={() => true}
          onOpen={vi.fn()}
          onRunPrimaryAction={onRunPrimaryAction}
        />
      </TooltipProvider>,
    );
    const waitingBtn = document.querySelector('[data-card-primary-action]') as HTMLButtonElement;
    expect(waitingBtn.getAttribute('data-card-primary-press-state')).toBe('waiting');
    expect(waitingBtn.textContent).toContain(ui.tasks.press.kanbanWaiting);
    expect(waitingBtn.textContent).toContain('2/3');
    expect(waitingBtn.className).toContain('text-muted-foreground');
  });
});
