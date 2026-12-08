// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ProjectRouteMilestones } from './project-route-milestones.js';

const openCardMock = vi.fn();
vi.mock('../../../app/shell/use-card-stack.js', () => ({
  useOpenCard: () => openCardMock,
}));

afterEach(() => {
  cleanup();
  openCardMock.mockReset();
});

/** Собирает минимальный переход маршрута для проверки блока вех. */
function makeTransition(patch: Partial<WorkflowTransition>): WorkflowTransition {
  return {
    id: 'tr-1',
    name: 'На экспертизу',
    toStageId: 'st-2',
    toStageName: 'Экспертиза',
    toStageColor: 'amber',
    requiresConfirmation: false,
    form: null,
    validators: [],
    blockedBy: [],
    canOverride: false,
    ...patch,
  } as WorkflowTransition;
}

describe('ProjectRouteMilestones', () => {
  it('показывает автовеху, открывает задачу в стеке по клику и не задваивает счётчик скрытых работ', () => {
    const onCloseDialog = vi.fn();
    const tr = makeTransition({
      milestoneAutoApply: true,
      blockedBy: [{ kind: 'scheme_milestone', title: 'На экспертизу', count: 2, hiddenCount: 1 }],
      milestoneWaiting: [
        {
          taskId: 'task-1',
          title: 'Разработка АР',
          stageName: 'В работе',
          folderId: 'f-1',
          folderName: 'АР-01',
          cardId: 'card-1',
        },
        // Защитный тест: даже если старый кэш прислал замаскированную запись, её папка не показывается.
        {
          taskId: null,
          title: '—',
          stageName: '—',
          folderId: 'secret-folder',
          folderName: 'Секретный комплект',
          cardId: 'card-secret',
        },
      ],
    });

    render(<ProjectRouteMilestones transitions={[tr]} onCloseDialog={onCloseDialog} />);

    expect(screen.getByText('На экспертизу')).toBeTruthy();
    expect(screen.getByText(ui.projectScheme.scheme.milestoneAutoBadge)).toBeTruthy();
    expect(
      screen.getByText(ui.projectScheme.scheme.milestoneWaitingCount.replace('{count}', '2')),
    ).toBeTruthy();
    expect(
      screen.getByText(ui.projectScheme.scheme.milestoneHiddenMore.replace('{count}', '1')),
    ).toBeTruthy();
    expect(screen.queryByText('Секретный комплект')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Разработка АР/ }));
    expect(onCloseDialog).toHaveBeenCalledTimes(1);
    expect(openCardMock).toHaveBeenCalledWith({ kind: 'task', id: 'task-1' });
  });

  it('возвращает null, если среди переходов нет вех', () => {
    const { container } = render(
      <ProjectRouteMilestones transitions={[makeTransition({})]} onCloseDialog={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });
});
