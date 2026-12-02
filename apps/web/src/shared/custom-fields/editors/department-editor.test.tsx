// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DepartmentEditor } from './department-editor.js';

const DEPT_ID = '11111111-1111-4111-8111-111111111111';

vi.mock('../../api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: DEPT_ID, name: 'Проектный отдел', depth: 0, isActive: true }],
}));

const DEF: CustomFieldDefinition = {
  id: '22222222-2222-4222-8222-222222222222',
  number: 1,
  name: 'Подразделение',
  type: 'department',
  description: null,
  settings: {},
  defaultValue: { kind: 'author_department' },
  bindings: { processTypeIds: [], projectTypeIds: [], nodeKindIds: [], employeeCard: false },
  dictionary: null,
  formula: null,
  isCompany: false,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

describe('DepartmentEditor — отображение предзаполненного подразделения (#437)', () => {
  afterEach(() => cleanup());

  it('находит название подразделения из справочника, если refs пуст (author_department)', () => {
    render(
      <DepartmentEditor
        definition={DEF}
        value={DEPT_ID}
        refs={[]}
        onCommit={vi.fn()}
        variant="window"
      />,
    );
    expect(screen.getByText('Проектный отдел')).toBeTruthy();
  });
});
