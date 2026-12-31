// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { TaskDetail } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  openCard: vi.fn(),
  useTaskDetail: vi.fn(),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mocks.openCard,
}));
vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: (id: string) => mocks.useTaskDetail(id),
}));

import { TaskHoverCardById, TaskHoverPreview, TaskLinkPreview } from './task-link-preview.js';

/** Превью ссылки на задачу в чате (#645): состав карточки, клик, недоступность. */

const TASK = '11111111-1111-4111-8111-111111111111';

function taskFixture(overrides: Partial<TaskDetail> = {}): TaskDetail {
  return {
    id: TASK,
    number: 125,
    title: 'Подготовить раздел АР стадии П',
    type: { id: 'type-1', name: 'Поручение', icon: 'square-check', color: 'info' },
    stage: {
      id: 'stage-1',
      name: 'В работе',
      order: 1,
      systemState: 'active',
      color: 'success',
    },
    priority: 'normal',
    deadline: new Date(Date.now() + 86_400_000).toISOString(),
    assignee: {
      id: 'user-1',
      displayName: 'Климович Александр Петрович',
      avatarUrl: null,
    },
    ...overrides,
  } as TaskDetail;
}

function mockTask(state: { data?: TaskDetail; isLoading?: boolean; isError?: boolean }): void {
  mocks.useTaskDetail.mockReturnValue({
    data: state.data,
    isLoading: state.isLoading ?? false,
    isError: state.isError ?? false,
  });
}

beforeEach(() => {
  mocks.openCard.mockReset();
  mocks.useTaskDetail.mockReset();
});

afterEach(cleanup);

describe('TaskLinkPreview (инлайн-ссылка #645, #1412)', () => {
  it('рендерит инлайн-ссылку со значком типа и названием задачи', () => {
    mockTask({ data: taskFixture() });
    const { container } = render(<TaskLinkPreview id={TASK} />);

    const link = screen.getByRole('link', { name: 'Подготовить раздел АР стадии П' });
    expect(link).toBeTruthy();
    expect(link.getAttribute('href')).toBe(`?cards=task:${TASK}`);
    expect(link.getAttribute('data-slot')).toBe('entity-inline-link');
    expect(container.querySelector('svg')).not.toBeNull();
    expect(mocks.useTaskDetail).toHaveBeenCalledWith(TASK);
  });

  it('клик открывает карточку задачи в приложении и останавливает всплытие', () => {
    mockTask({ data: taskFixture() });
    const parentClick = vi.fn();
    render(
      <div onClick={parentClick}>
        <TaskLinkPreview id={TASK} />
      </div>,
    );

    fireEvent.click(screen.getByRole('link', { name: 'Подготовить раздел АР стадии П' }));
    expect(mocks.openCard).toHaveBeenCalledWith({ kind: 'task', id: TASK });
    expect(parentClick).not.toHaveBeenCalled();
  });

  it('нет доступа или задача удалена — нейтральная заглушка без названия', () => {
    mockTask({ isError: true });
    render(<TaskLinkPreview id={TASK} />);

    expect(screen.getByText('Задача недоступна')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('загрузка — инлайн-скелетон без текста задачи', () => {
    mockTask({ isLoading: true });
    const { container } = render(<TaskLinkPreview id={TASK} />);

    expect(container.textContent).toBe('');
    expect(container.querySelector('[data-slot="entity-inline-skeleton"]')).not.toBeNull();
  });

  it('режим passive рендерит нейтральный span без ссылки, а Ctrl-клик не вызывает openCard', () => {
    mockTask({ data: taskFixture() });
    const { container } = render(<TaskLinkPreview id={TASK} passive />);
    expect(container.querySelector('[data-slot="entity-inline-passive"]')).not.toBeNull();
    expect(screen.queryByRole('link')).toBeNull();

    cleanup();
    render(<TaskLinkPreview id={TASK} />);
    fireEvent.click(screen.getByRole('link', { name: 'Подготовить раздел АР стадии П' }), {
      ctrlKey: true,
    });
    expect(mocks.openCard).not.toHaveBeenCalled();
  });

  it('TaskHoverPreview отображает номер, тип, стадию, ответственного, приоритет, просрочку и год в подсказке срока', () => {
    const currentYear = new Date().getFullYear();
    const { container } = render(
      <TaskHoverPreview
        task={taskFixture({
          priority: 'high',
          deadline: `${currentYear}-12-31T14:00:00.000Z`,
        })}
      />,
    );
    expect(screen.getByText('Подготовить раздел АР стадии П')).toBeTruthy();
    expect(screen.getByText('№ 125')).toBeTruthy();
    expect(screen.getByText('Поручение')).toBeTruthy();
    expect(screen.getByText('В работе')).toBeTruthy();
    expect(screen.getByText('Александр Климович')).toBeTruthy();
    expect(screen.getByText('Высокий')).toBeTruthy();
    expect(container.querySelector('[title]')?.getAttribute('title')).toContain(
      String(currentYear),
    );

    cleanup();
    render(
      <TaskHoverPreview
        task={taskFixture({
          priority: 'urgent',
          deadline: new Date(Date.now() - 86_400_000).toISOString(),
        })}
      />,
    );
    expect(screen.getByText('Срочный')).toBeTruthy();
    expect(screen.getByText('Просрочена')).toBeTruthy();
  });

  it('TaskHoverCardById скрывает кэшированную задачу при isError=true (#1910)', () => {
    mockTask({ data: taskFixture(), isError: true });
    render(<TaskHoverCardById id={TASK} />);

    expect(screen.getByText('Задача недоступна')).toBeTruthy();
    expect(screen.queryByText('Подготовить раздел АР стадии П')).toBeNull();
  });
});
