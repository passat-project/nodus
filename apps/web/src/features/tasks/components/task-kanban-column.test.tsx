// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TASK_TITLE_MAX_LENGTH, ui } from '@nodus/contracts';

import type { MergedKanbanColumn } from '../../../shared/lib/board/merged-columns.js';
import { TaskKanbanColumn } from './task-kanban-column.js';

vi.mock('../../../shared/ui/board/board-column.js', () => ({
  BoardColumn: ({ quickAdd }: { quickAdd?: { addButtonLabel: string; maxLength?: number } }) => (
    <div data-testid="board-column" data-quick-max={quickAdd?.maxLength ?? ''}>
      {quickAdd ? <button type="button">{quickAdd.addButtonLabel}</button> : null}
    </div>
  ),
}));

vi.mock('../../../shared/ui/board/board-sortable-card.js', () => ({
  BoardSortableCard: () => null,
}));

const COLUMN: MergedKanbanColumn = {
  id: 'stage-1',
  name: 'В работе',
  order: 1,
  systemState: 'active',
  color: 'info',
  count: 0,
  overdueCount: 0,
  stageIds: ['stage-1'],
  stagesByType: {},
};

afterEach(cleanup);

describe('TaskKanbanColumn — быстрое создание (#1689)', () => {
  it('показывает кнопку быстрого создания только когда canQuickCreate = true', () => {
    const baseProps = {
      stage: COLUMN,
      cards: [],
      filtering: false,
      totalCount: 0,
      hasNext: false,
      loadingMore: false,
      onLoadMore: vi.fn(),
      dropDisabled: false,
      dndDisabled: false,
      isAllTypes: false,
      numberById: new Map<string, number>(),
      isVisible: () => true,
      fields: [],
      busyTaskId: null,
      onRunPrimaryAction: vi.fn(),
      onRunSecondaryAction: vi.fn(),
      onQuickCreate: vi.fn(),
    };

    const { rerender } = render(<TaskKanbanColumn {...baseProps} canQuickCreate />);
    expect(screen.getByRole('button', { name: ui.tasks.create })).toBeTruthy();
    expect(screen.getByTestId('board-column').getAttribute('data-quick-max')).toBe(
      String(TASK_TITLE_MAX_LENGTH),
    );

    rerender(<TaskKanbanColumn {...baseProps} canQuickCreate={false} />);
    expect(screen.queryByRole('button', { name: ui.tasks.create })).toBeNull();
  });
});
