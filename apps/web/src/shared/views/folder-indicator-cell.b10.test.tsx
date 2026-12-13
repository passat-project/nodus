// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type CustomFieldDefinition, type FolderIndicatorDef } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FolderIndicatorCell } from './folder-indicator-cell.js';

const LINK_FIELD_DEF: CustomFieldDefinition = {
  id: '55700000-0000-4000-8000-000000000001',
  number: 1,
  type: 'link',
  name: 'Файл',
  hint: null,
  settings: {},
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    resourceTypeIds: [],
    employeeCard: false,
  },
  sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('FolderIndicatorCell: новые извлечения Б10 и #558', () => {
  afterEach(() => cleanup());

  const basePointer = {
    kind: 'pointer_task' as const,
    v: 'Изм. 1',
    taskId: 't1',
    taskNumber: 42,
    taskTitle: 'Изм. 1 — ОВ1.1',
    stageId: 'st-1',
    stageName: 'Выдано в печать',
    stageColor: 'info',
    systemState: 'active' as const,
    outcome: null,
    resultIssued: true,
    extraCount: 0,
    assigneeId: 'u1',
    assigneeName: 'Иванов',
    deadline: '2026-12-20T00:00:00.000Z',
  };

  it('рендерит UNC-путь через PathValue при extract=field и пустой прочерк при null', () => {
    const def: FolderIndicatorDef = {
      id: 'ind-file',
      name: 'Актуальный файл',
      kind: 'pointer',
      showInTree: false,
      where: [],
      source: {
        kind: 'folder_tasks',
        typeIds: [],
        mode: 'issued_only',
        order: 'latest_issued',
        extract: { kind: 'field', fieldId: LINK_FIELD_DEF.id },
      },
    };
    const { rerender } = render(
      <FolderIndicatorCell
        value={{ ...basePointer, v: '\\\\fileserver\\Projects\\OV1.1.pdf' }}
        def={def}
        fieldDef={LINK_FIELD_DEF}
        variant="panel"
      />,
    );
    expect(screen.getByText('OV1.1.pdf')).toBeTruthy();

    rerender(<FolderIndicatorCell value={{ ...basePointer, v: null }} def={def} variant="table" />);
    expect(screen.getByText(ui.nodeKinds.indicators.emptyDash)).toBeTruthy();
  });

  it('рендерит extract=deadline, assignee, task_ref (кликабельно) и pointer_registry', () => {
    const onOpenTask = vi.fn();
    const mkDef = (extract: 'deadline' | 'assignee' | 'task_ref'): FolderIndicatorDef => ({
      id: `ind-${extract}`,
      name: extract,
      kind: 'pointer',
      showInTree: false,
      where: [],
      source: {
        kind: 'folder_tasks',
        typeIds: [],
        mode: 'active_or_issued',
        order: 'newest',
        extract: { kind: extract },
      },
    });

    const { rerender } = render(
      <FolderIndicatorCell value={basePointer} def={mkDef('deadline')} variant="table" />,
    );
    expect(screen.getByText(/20/)).toBeTruthy();

    rerender(<FolderIndicatorCell value={basePointer} def={mkDef('assignee')} variant="table" />);
    expect(screen.getByText('Иванов')).toBeTruthy();

    rerender(
      <FolderIndicatorCell
        value={basePointer}
        def={mkDef('task_ref')}
        variant="table"
        onOpenTask={onOpenTask}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /#42/ }));
    expect(onOpenTask).toHaveBeenCalledWith('t1');

    rerender(
      <FolderIndicatorCell
        value={{
          kind: 'pointer_registry',
          registryId: 'reg-1',
          rowId: 'r1',
          rowNumber: '123-1',
          v: '123-1',
        }}
        variant="tree"
      />,
    );
    expect(screen.getByText('123-1')).toBeTruthy();
  });
});
