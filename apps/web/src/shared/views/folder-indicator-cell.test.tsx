// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FolderIndicatorDef, FolderIndicatorValue, FolderListItem } from '@nodus/contracts';

import { FolderIndicatorCell } from './folder-indicator-cell.js';
import { makeFolderTableFields } from './folder-table-fields.js';
import { groupFieldOptions, numericFieldOptions } from './list-ext/list-field-options.js';
import { folderRowValue } from './list-ext/list-field-values.js';

const TASK_ID = '10000000-0000-4000-8000-000000000001';
const STAGE_ID = '20000000-0000-4000-8000-000000000001';
const IND_1 = '30000000-0000-4000-8000-000000000001';
const IND_2 = '30000000-0000-4000-8000-000000000002';

describe('FolderIndicatorCell и табличные поля показателей (#865)', () => {
  afterEach(cleanup);

  const pointerVal: FolderIndicatorValue = {
    kind: 'pointer_task',
    v: STAGE_ID,
    taskId: TASK_ID,
    taskNumber: 42,
    taskTitle: 'Выпуск КР',
    stageId: STAGE_ID,
    stageName: 'В проверке',
    stageColor: 'blue',
    systemState: 'active',
    outcome: null,
    resultIssued: false,
    assigneeId: null,
    assigneeName: 'Иванов И.',
    deadline: '2026-12-20T00:00:00.000Z',
    extraCount: 2,
  };

  it('панельный и древовидный режимы рендерят статус, кликабельную задачу, исполнителя и +N', () => {
    const onOpenTask = vi.fn();
    const { rerender } = render(
      <FolderIndicatorCell value={pointerVal} variant="panel" onOpenTask={onOpenTask} />,
    );
    expect(screen.getByText('В проверке')).toBeTruthy();
    expect(screen.getByText('+2 в работе')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Выпуск КР/ }));
    expect(onOpenTask).toHaveBeenCalledWith(TASK_ID);

    rerender(<FolderIndicatorCell value={pointerVal} variant="tree" />);
    expect(screen.getByText('В проверке')).toBeTruthy();

    rerender(<FolderIndicatorCell value={null} variant="table" />);
    expect(screen.getByText('—')).toBeTruthy();
  });

  it('рендерит все виды сводок и указатель реестра', () => {
    const { rerender } = render(
      <FolderIndicatorCell value={{ kind: 'summary_ratio', v: 12, matched: 12, total: 30 }} />,
    );
    expect(screen.getByText('12 из 30')).toBeTruthy();

    rerender(<FolderIndicatorCell value={{ kind: 'summary_bool', v: null, total: 0 }} />);
    expect(screen.getByText('—')).toBeTruthy();

    rerender(<FolderIndicatorCell value={{ kind: 'summary_bool', v: true, total: 3 }} />);
    expect(screen.getByText('Да')).toBeTruthy();

    rerender(<FolderIndicatorCell value={{ kind: 'summary_number', v: 42, total: 5 }} />);
    expect(screen.getByText('42')).toBeTruthy();

    rerender(
      <FolderIndicatorCell
        value={{
          kind: 'pointer_registry',
          v: 'Запись 5',
          registryId: TASK_ID,
          rowId: STAGE_ID,
          rowNumber: '05',
        }}
      />,
    );
    expect(screen.getByText('Запись 5')).toBeTruthy();

    rerender(
      <FolderIndicatorCell
        value={{ kind: 'summary_value', v: { amount: 150, currencyId: TASK_ID } }}
      />,
    );
    expect(screen.getByText(/150/)).toBeTruthy();
  });

  it('makeFolderTableFields, groupFieldOptions, numericFieldOptions и fieldValueOf поддерживают ind.*', () => {
    const indicators: FolderIndicatorDef[] = [
      {
        id: IND_1,
        kind: 'pointer',
        name: 'Текущий этап',
        showInTree: true,
        source: {
          kind: 'folder_tasks',
          typeIds: [],
          mode: 'active_or_issued',
          order: 'newest',
          extract: { kind: 'stage' },
        },
        where: [],
      },
      {
        id: IND_2,
        kind: 'summary',
        name: 'Всего задач',
        showInTree: false,
        source: { kind: 'folder_tasks', typeIds: [] },
        where: [],
        aggregate: { fn: 'count' },
      },
    ];
    const cols = makeFolderTableFields({
      kinds: [{ id: 'k1', name: 'Вид', indicators }],
    });
    const indCol = cols.find((c) => c.id === `ind.${IND_1}`);
    expect(indCol?.label).toBe('Текущий этап');

    const row = {
      id: 'n1',
      name: 'Папка 1',
      kindId: 'k1',
      code: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      customFields: {},
      indicatorValues: {
        [IND_1]: pointerVal,
        [IND_2]: { kind: 'summary_number', v: 7, total: 7 },
      },
    } as unknown as FolderListItem;

    expect(indCol?.sortValue?.(row)).toBe(STAGE_ID);
    expect(folderRowValue(row, `ind.${IND_1}`)).toBe(STAGE_ID);
    expect(folderRowValue(row, `ind.${IND_2}`)).toBe(7);

    expect(
      groupFieldOptions('folder', [], indicators).some((o) => o.value === `ind.${IND_1}`),
    ).toBe(true);
    expect(
      numericFieldOptions('folder', [], indicators).some((o) => o.value === `ind.${IND_2}`),
    ).toBe(true);
    expect(
      numericFieldOptions('folder', [], indicators).some((o) => o.value === `ind.${IND_1}`),
    ).toBe(false);
  });
});
