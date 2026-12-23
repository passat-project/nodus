// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectExternalTaskMembersSection } from './project-external-task-members.js';

afterEach(cleanup);

/** Тесты секции «Только в задачах» во вкладке «Участники» закрытого проекта (#1794). */
describe('ProjectExternalTaskMembersSection', () => {
  const sampleItems = [
    {
      user: { id: 'u-ext-1', displayName: 'Климович Александр', avatarUrl: null },
      tasks: [
        { id: 't-1', number: 101, title: 'Согласовать кандидата на ГИПа' },
        { id: 't-2', number: 104, title: 'Проверить портфолио архитектора' },
      ],
    },
  ];

  it('ничего не рендерит, если внешних сотрудников нет', () => {
    const { container } = render(
      <ProjectExternalTaskMembersSection
        items={[]}
        onOpenEmployee={vi.fn()}
        onOpenTask={vi.fn()}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('показывает сотрудника, открывает поповер с задачами по клику на чип и открывает задачу/сотрудника', () => {
    const onOpenEmployee = vi.fn();
    const onOpenTask = vi.fn();
    render(
      <ProjectExternalTaskMembersSection
        items={sampleItems}
        onOpenEmployee={onOpenEmployee}
        onOpenTask={onOpenTask}
      />,
    );

    expect(screen.getByText('Только в задачах')).toBeTruthy();
    fireEvent.click(screen.getByText('Климович Александр'));
    expect(onOpenEmployee).toHaveBeenCalledWith('u-ext-1');

    fireEvent.click(screen.getByRole('button', { name: /Задач: 2/ }));
    expect(screen.getByText('№ 101')).toBeTruthy();
    expect(screen.getByText('Согласовать кандидата на ГИПа')).toBeTruthy();

    fireEvent.click(screen.getByText('Согласовать кандидата на ГИПа'));
    expect(onOpenTask).toHaveBeenCalledWith('t-1');
  });
});
