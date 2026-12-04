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
  hint: null,
  settings: {},
  defaultValue: { kind: 'author_department' },
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: {
    processTypeIds: [],
    projectTypeIds: [],
    nodeKindIds: [],
    registryIds: [],
    employeeCard: false,
  },
  dictionary: null,
  sortOrder: 0,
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
        disabled={false}
        onCommit={vi.fn()}
        variant="form"
      />,
    );
    expect(screen.getByText('Проектный отдел')).toBeTruthy();
  });
});
