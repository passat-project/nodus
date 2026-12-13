// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type CustomFieldDefinition, type WorkflowDraftStage } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StageReadOnlyFields } from './stage-read-only-fields.js';

const TYPE_ID = '55700000-0000-4000-8000-000000000091';
const FIELD_FILE = '55700000-0000-4000-8000-000000000001';
const FIELD_CNT = '55700000-0000-4000-8000-000000000002';

const mockDefs = vi.hoisted((): CustomFieldDefinition[] => [
  {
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
      processTypeIds: ['55700000-0000-4000-8000-000000000091'],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: '55700000-0000-4000-8000-000000000002',
    number: 2,
    type: 'counter',
    name: 'Счётчик',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: ['55700000-0000-4000-8000-000000000091'],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
]);

vi.mock('../../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: mockDefs }),
}));

describe('StageReadOnlyFields (#557)', () => {
  afterEach(() => cleanup());

  const stage: WorkflowDraftStage = {
    id: 'st-1',
    code: null,
    name: 'Выдано в печать',
    color: 'info',
    sortOrder: 0,
    systemState: 'active',
    outcome: null,
    resultIssued: true,
    readOnlyFields: [`cf.${FIELD_FILE}`],
    isInitial: false,
  };

  it('показывает выбранные поля, позволяет добавить и снять поле и скрывает счётчики', () => {
    expect(FIELD_CNT).toBeTruthy();
    const onChange = vi.fn();
    render(
      <StageReadOnlyFields stage={stage} typeId={TYPE_ID} readOnly={false} onChange={onChange} />,
    );

    expect(screen.getByText('Файл')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: ui.common.remove }));
    expect(onChange).toHaveBeenCalledWith([]);

    fireEvent.click(screen.getByRole('button', { name: ui.common.add }));
    expect(screen.queryByText('Счётчик')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.tasks.description }));
    expect(onChange).toHaveBeenCalledWith([`cf.${FIELD_FILE}`, 'description']);
  });
});
