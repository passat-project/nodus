// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ui,
  type TaskPrimaryAction,
  type WorkflowAction,
  type WorkflowTransition,
} from '@nodus/contracts';
import { TooltipProvider } from '@nodus/ui/components/tooltip';

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock('../../../shared/api-client.js', () => ({ api: apiMock }));

import { KanbanCardMoreMenu } from './kanban-card-more-menu.js';

/** Unit-тесты ленивого выпадающего меню split-кнопки на карточке канбана (#438). */
afterEach(() => {
  cleanup();
  apiMock.mockReset();
});

const PRIMARY: TaskPrimaryAction = {
  kind: 'transition',
  id: '10000000-0000-4000-8000-000000000001',
  name: 'Согласовать',
  needsForm: false,
  blocked: false,
  blockedReason: null,
  hasMore: true,
};

const TRANSITIONS: WorkflowTransition[] = [
  {
    id: PRIMARY.id,
    name: 'Согласовать',
    toStageId: '20000000-0000-4000-8000-000000000001',
    toStageName: 'Согласовано',
    toStageColor: 'success',
    toStageOrder: 1,
    toStageState: 'closed',
    toStageOutcome: 'success',
    display: 'primary',
    intent: 'action',
    blockedBy: [],
    canOverride: false,
    validators: [],
    form: null,
  },
  {
    id: '10000000-0000-4000-8000-000000000002',
    name: 'Отклонить',
    toStageId: '20000000-0000-4000-8000-000000000002',
    toStageName: 'Отклонено',
    toStageColor: 'danger',
    toStageOrder: 2,
    toStageState: 'closed',
    toStageOutcome: 'rejected',
    display: 'button',
    intent: 'action',
    blockedBy: [],
    canOverride: false,
    validators: [],
    form: null,
  },
  {
    id: '10000000-0000-4000-8000-000000000003',
    name: 'Отменить',
    toStageId: '20000000-0000-4000-8000-000000000003',
    toStageName: 'Отменена',
    toStageColor: 'neutral',
    toStageOrder: 3,
    toStageState: 'closed',
    toStageOutcome: 'cancelled',
    display: 'menu',
    intent: 'service',
    blockedBy: [{ kind: 'no_open_subtasks', count: 1 }],
    canOverride: false,
    validators: [],
    form: null,
  },
  {
    id: '10000000-0000-4000-8000-000000000004',
    name: 'Списать и сдать',
    toStageId: '20000000-0000-4000-8000-000000000004',
    toStageName: 'На проверке',
    toStageColor: 'info',
    toStageState: 'done',
    toStageOutcome: null,
    toStageOrder: 4,
    display: 'button',
    intent: 'action',
    blockedBy: [{ kind: 'time_logged' }],
    canOverride: false,
    validators: [],
    form: null,
  },
];

const ACTIONS: WorkflowAction[] = [
  {
    id: '30000000-0000-4000-8000-000000000001',
    name: 'Напомнить',
    display: 'button',
    intent: 'service',
    blockedBy: [],
    validators: [],
    form: null,
  },
];

function renderMenu(onSelect = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <KanbanCardMoreMenu taskId="task-1" primary={PRIMARY} onSelect={onSelect} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('KanbanCardMoreMenu (#438)', () => {
  it('не запрашивает API до открытия; при открытии показывает компактный список без текста блокировки в строке и вызывает onSelect', async () => {
    apiMock.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/transitions') ? TRANSITIONS : ACTIONS),
    );
    const onSelect = vi.fn();
    renderMenu(onSelect);

    // До клика по стрелочке запросов нет (ноль лишней нагрузки на доску).
    expect(apiMock).not.toHaveBeenCalled();

    const trigger = screen.getByRole('button', { name: ui.tasks.moreActions });
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    fireEvent.click(trigger);

    // Главная кнопка «Согласовать» отфильтрована, остальные видимы.
    const rejectItem = await screen.findByText('Отклонить');
    expect(screen.queryByText('Согласовать')).toBeNull();
    expect(screen.getByText('Напомнить')).toBeTruthy();
    expect(screen.getByText('Отменить')).toBeTruthy();
    // Причина внешнего блокера не выводится текстом в строке — только замочек слева с тултипом.
    // Переход с вводным условием (`time_logged`) замочек не получает (#1441).
    expect(screen.queryByText(ui.tasks.gate.no_open_subtasks, { exact: false })).toBeNull();
    expect(document.querySelectorAll('[data-card-more-lock]').length).toBe(1);

    fireEvent.click(rejectItem);
    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(onSelect).toHaveBeenCalledWith({
      kind: 'transition',
      transition: TRANSITIONS[1],
    });
  });

  it('стрелочка split-кнопки согласует тон с состоянием press (вы нажали / ожидание) (#1360)', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const pressedPrimary: TaskPrimaryAction = {
      ...PRIMARY,
      kind: 'press',
      press: { pressed: 1, total: 3, canSubmit: false, myState: 'pressed' },
    };
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <KanbanCardMoreMenu taskId="task-1" primary={pressedPrimary} onSelect={vi.fn()} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const trigger = screen.getByRole('button', { name: ui.tasks.moreActions });
    expect(trigger.className).toContain('text-success');

    rerender(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <KanbanCardMoreMenu
            taskId="task-1"
            primary={{
              ...PRIMARY,
              kind: 'press',
              press: { pressed: 1, total: 3, canSubmit: false, myState: null },
            }}
            onSelect={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('button', { name: ui.tasks.moreActions }).className).toContain(
      'text-muted-foreground',
    );
  });
});
