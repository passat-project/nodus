// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  mobile: true,
  projectsEnabled: true,
  search: {} as { mobileTab?: string; tab?: string },
  navigate: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mocks.navigate,
  useSearch: () => mocks.search,
}));

vi.mock('../shared/lib/use-mobile.js', () => ({
  useIsMobile: () => mocks.mobile,
}));

vi.mock('../shared/api/module-available.js', () => ({
  useModuleEnabled: () => mocks.projectsEnabled,
}));

vi.mock('../shared/api/tasks-counters.js', () => ({
  useTaskCounters: () => ({ data: undefined }),
}));

vi.mock('../shared/api/projects-counters.js', () => ({
  useProjectCounters: () => ({ data: undefined }),
}));

vi.mock('../features/tasks/pages/tasks-page.js', () => ({
  TasksPage: ({
    isActiveTab,
    mobileOverlayHost,
  }: {
    isActiveTab?: boolean;
    mobileOverlayHost?: HTMLElement | null;
  }) => (
    <div
      data-testid="tasks-panel"
      data-active={String(Boolean(isActiveTab ?? true))}
      data-has-overlay={String(Boolean(mobileOverlayHost))}
    />
  ),
}));

vi.mock('../shared/access/module-access-matrix.js', () => ({
  ModuleAccessMatrix: ({ module }: { module: string }) => (
    <div data-testid="access-matrix" data-module={module} />
  ),
}));

vi.mock('../features/projects/pages/projects-page.js', () => ({
  ProjectsPage: ({
    isActiveTab,
    mobileOverlayHost,
  }: {
    isActiveTab?: boolean;
    mobileOverlayHost?: HTMLElement | null;
  }) => (
    <div
      data-testid="projects-panel"
      data-active={String(Boolean(isActiveTab ?? true))}
      data-has-overlay={String(Boolean(mobileOverlayHost))}
    />
  ),
}));

import { ProjectsRoute, TasksRoute } from './tasks-route.js';

describe('TasksRoute / ProjectsRoute', () => {
  beforeEach(() => {
    mocks.mobile = true;
    mocks.projectsEnabled = true;
    mocks.search = {};
    mocks.navigate.mockReset();
  });

  afterEach(cleanup);

  it('на телефоне объединяет Задачи и Проекты в MobileTabPager с неподвижным overlay-слоем', () => {
    render(<TasksRoute />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      ui.nav.tasks,
      ui.nav.projects,
    ]);
    const tasksPanel = screen.getByTestId('tasks-panel');
    expect(tasksPanel.dataset.active).toBe('true');
    expect(tasksPanel.dataset.hasOverlay).toBe('true');

    fireEvent.click(screen.getByRole('tab', { name: ui.nav.projects }));
    expect(mocks.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ to: '/tasks', replace: true }),
    );
  });

  it('на десктопе рендерит исходные разделы без мобильного пейджера, а на /projects открывает вкладку Проекты', () => {
    render(<ProjectsRoute />);
    expect(screen.getByTestId('projects-panel').dataset.active).toBe('true');

    cleanup();
    mocks.mobile = false;
    render(<TasksRoute />);
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByTestId('tasks-panel')).toBeTruthy();
  });

  it('при tab=access открывает матрицу прав задач и проектов (#1961)', () => {
    mocks.mobile = false;
    mocks.search = { tab: 'access' };
    render(<TasksRoute />);
    expect(screen.getByTestId('access-matrix').dataset.module).toBe('tasks');

    cleanup();
    render(<ProjectsRoute />);
    expect(screen.getByTestId('access-matrix').dataset.module).toBe('projects');
  });
});
