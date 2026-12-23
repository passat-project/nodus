// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectListItem } from '@nodus/contracts';

import { MobileProjectCardList } from './mobile-project-card-list.js';

function makeProject(overrides: Partial<ProjectListItem> = {}): ProjectListItem {
  return {
    id: 'proj-1',
    name: 'Реконструкция цеха №4',
    code: 'ПР-204',
    color: 'blue',
    stage: { id: 'st-1', name: 'В работе', color: 'info', systemState: 'in_progress' },
    archivedAt: null,
    visibility: 'open',
    myMembership: { roles: ['manager'] },
    manager: { id: 'u-1', displayName: 'Сергей Волков', avatarUrl: null },
    assistants: [],
    membersCount: 8,
    membersPreview: [],
    portfolio: { id: 'pf-1', name: 'Промстрой' },
    type: null,
    client: null,
    endDate: '2026-12-30',
    activityAt: '2026-12-06T12:00:00.000Z',
    ...overrides,
  } as unknown as ProjectListItem;
}

describe('MobileProjectCardList', () => {
  afterEach(() => {
    cleanup();
  });

  it('отображает карточки проектов и открывает проект по нажатию', () => {
    const onOpenProject = vi.fn();
    render(
      <MobileProjectCardList
        projects={[makeProject()]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenProject={onOpenProject}
        emptyTitle="Проектов нет"
      />,
    );

    expect(screen.getByText('Реконструкция цеха №4')).toBeTruthy();
    expect(screen.getByText('ПР-204')).toBeTruthy();
    expect(screen.getByText('Промстрой')).toBeTruthy();

    fireEvent.click(screen.getByRole('button'));
    expect(onOpenProject).toHaveBeenCalledWith('proj-1');
  });

  it('показывает пустое состояние, когда проектов нет', () => {
    render(
      <MobileProjectCardList
        projects={[]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenProject={vi.fn()}
        emptyTitle="Проектов не найдено"
      />,
    );
    expect(screen.getByText('Проектов не найдено')).toBeTruthy();
  });

  it('скрепка на мобильной карточке переключает закрепление без открытия карточки', () => {
    const onOpenProject = vi.fn();
    const onTogglePin = vi.fn();
    const pinnedProject = makeProject({ isPinned: true });
    render(
      <MobileProjectCardList
        projects={[pinnedProject]}
        isLoading={false}
        onLoadMore={vi.fn()}
        onOpenProject={onOpenProject}
        onTogglePin={onTogglePin}
        emptyTitle="Проектов нет"
      />,
    );

    const pinButton = screen.getByRole('button', { name: 'Открепить проект' });
    expect(pinButton.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pinButton);
    expect(onTogglePin).toHaveBeenCalledWith(pinnedProject);
    expect(onOpenProject).not.toHaveBeenCalled();
  });
});
