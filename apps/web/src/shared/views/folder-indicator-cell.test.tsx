// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FolderIndicatorValue } from '@nodus/contracts';

import { FolderIndicatorCell } from './folder-indicator-cell.js';

const TASK_ID = '10000000-0000-4000-8000-000000000001';
const STAGE_ID = '20000000-0000-4000-8000-000000000001';

describe('FolderIndicatorCell (#865)', () => {
  const pointerVal: FolderIndicatorValue = {
    kind: 'pointer_task',
    v: STAGE_ID,
    taskId: TASK_ID,
    taskNumber: 42,
    taskTitle: 'Проверка тома',
    stageId: STAGE_ID,
    stageName: 'В проверке',
    stageColor: 'amber',
    systemState: 'active',
    outcome: null,
    resultIssued: false,
    assigneeId: null,
    assigneeName: 'Иванов И.И.',
    deadline: '2026-12-20T00:00:00.000Z',
    extraCount: 2,
  };

  it('панельный режим рендерит статус, кликабельную задачу, исполнителя и +N в работе', () => {
    const onOpenTask = vi.fn();
    render(<FolderIndicatorCell value={pointerVal} variant="panel" onOpenTask={onOpenTask} />);
    expect(screen.getByText('В проверке')).toBeTruthy();
    expect(screen.getByText('+2 в работе')).toBeTruthy();
    expect(screen.getByText(/Иванов И.И./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Проверка тома/ }));
    expect(onOpenTask).toHaveBeenCalledWith(TASK_ID);
  });

  it('сводка ratio рендерит «N из M», пустая all — прочерк «—»', () => {
    const { rerender } = render(
      <FolderIndicatorCell value={{ kind: 'summary_ratio', v: 12, matched: 12, total: 30 }} />,
    );
    expect(screen.getByText('12 из 30')).toBeTruthy();
    rerender(<FolderIndicatorCell value={{ kind: 'summary_bool', v: null, total: 0 }} />);
    expect(screen.getByText('—')).toBeTruthy();
  });
});
