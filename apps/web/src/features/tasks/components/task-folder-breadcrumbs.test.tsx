// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeBreadcrumbHiddenCount, TaskFolderBreadcrumbs } from './task-folder-breadcrumbs.js';

afterEach(cleanup);

const mockUseTaskDetail = vi.fn();
const mockOpenCard = vi.fn();
const mockOpenProjectFolderViaBridge = vi.fn();

vi.mock('../api/tasks-api.js', () => ({
  useTaskDetail: (...args: unknown[]) => mockUseTaskDetail(...args),
}));

vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => mockOpenCard,
}));

vi.mock('../../../shared/lib/card-bridge.js', () => ({
  openProjectFolderViaBridge: (...args: unknown[]) => mockOpenProjectFolderViaBridge(...args),
}));

describe('computeBreadcrumbHiddenCount (#2068)', () => {
  it('не прячет ни одной папки, пока весь путь помещается в доступную ширину', () => {
    expect(computeBreadcrumbHiddenCount(800, [150, 120, 130, 140, 100], 16, 26)).toBe(0);
  });

  it('прячет минимально необходимое число промежуточных папок при нехватке ширины', () => {
    // Полная ширина: 150 + 140 + 140 + 140 + 120 + 4*16 = 754 > 500.
    // Скрыть 1 (индекс 1): 150 + 16 + 26 + (16+140) + (16+140) + (16+120) = 640 > 500.
    // Скрыть 2 (индексы 1, 2): 150 + 16 + 26 + (16+140) + (16+120) = 484 <= 500 -> 2.
    expect(computeBreadcrumbHiddenCount(500, [150, 140, 140, 140, 120], 16, 26)).toBe(2);
  });

  it('при экстремально узком контейнере оставляет проект и текущую папку', () => {
    expect(computeBreadcrumbHiddenCount(220, [150, 140, 140, 140, 120], 16, 26)).toBe(3);
  });
});

describe('TaskFolderBreadcrumbs (#2068)', () => {
  beforeEach(() => {
    mockUseTaskDetail.mockReset();
    mockOpenCard.mockReset();
    mockOpenProjectFolderViaBridge.mockReset();
  });

  it('не рендерится для задач без папки', () => {
    mockUseTaskDetail.mockReturnValue({
      data: {
        id: 't-1',
        project: { id: 'p-1', name: 'Проект А' },
        nodeRef: null,
        nodePath: undefined,
      },
      error: null,
    });
    const { container } = render(<TaskFolderBreadcrumbs taskId="t-1" />);
    expect(container.firstChild).toBeNull();
  });

  it('отображает полную цепочку папок с иконками видов и открывает проект и любую папку по клику', () => {
    mockUseTaskDetail.mockReturnValue({
      data: {
        id: 't-1',
        project: { id: 'p-1', name: '50-23 Недра Нежин' },
        nodeRef: { id: 'n-2', name: 'Сметы', icon: 'listTree' },
        nodePath: [
          { id: 'n-1', name: 'Вторая очередь', icon: 'route' },
          { id: 'n-2', name: 'Сметы', icon: 'listTree' },
        ],
      },
      error: null,
    });

    render(<TaskFolderBreadcrumbs taskId="t-1" />);
    const projectBtn = screen.getByRole('button', { name: '50-23 Недра Нежин' });
    const folder1Btn = screen.getByRole('button', { name: 'Вторая очередь' });
    const folder2Btn = screen.getByRole('button', { name: 'Сметы' });

    // У каждой папки в крошке есть монохромная svg-иконка её вида.
    expect(folder1Btn.querySelector('svg')).toBeTruthy();
    expect(folder2Btn.querySelector('svg')).toBeTruthy();

    fireEvent.click(projectBtn);
    expect(mockOpenCard).toHaveBeenCalledWith({ kind: 'project', id: 'p-1' }, expect.anything());

    fireEvent.click(folder1Btn);
    expect(mockOpenProjectFolderViaBridge).toHaveBeenCalledWith('p-1', 'n-1');

    fireEvent.click(folder2Btn);
    expect(mockOpenProjectFolderViaBridge).toHaveBeenCalledWith('p-1', 'n-2');
  });

  it('без переполнения показывает все 5 папок целиком без кнопки «…»', () => {
    mockUseTaskDetail.mockReturnValue({
      data: {
        id: 't-1',
        project: { id: 'p-1', name: '50-23 Недра Нежин' },
        nodeRef: { id: 'n-5', name: 'Сметы', icon: 'listTree' },
        nodePath: [
          { id: 'n-1', name: 'Вторая очередь', icon: 'route' },
          { id: 'n-2', name: 'Этап 63.5', icon: 'flag' },
          { id: 'n-3', name: 'Корпус 16', icon: 'building' },
          { id: 'n-4', name: 'ОВ1.1', icon: 'layers' },
          { id: 'n-5', name: 'Сметы', icon: 'listTree' },
        ],
      },
      error: null,
    });

    render(<TaskFolderBreadcrumbs taskId="t-1" />);
    expect(screen.getByRole('button', { name: 'Вторая очередь' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Этап 63.5' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Корпус 16' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ОВ1.1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Сметы' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Промежуточные папки' })).toBeNull();
  });
});
