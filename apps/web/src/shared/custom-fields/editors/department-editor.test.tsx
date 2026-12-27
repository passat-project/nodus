// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

const DEPT_ID = '11111111-1111-4111-8111-111111111111';

const departments = vi.hoisted(() => [
  { id: 'd-1', name: 'Управление', depth: 0, isActive: true },
  { id: '11111111-1111-4111-8111-111111111111', name: 'Проектный отдел', depth: 1, isActive: true },
  { id: 'd-3', name: 'Архив', depth: 1, isActive: false },
]);

vi.mock('../../api/departments-list.js', () => ({
  useDepartmentsList: () => departments,
}));

import { DepartmentEditor } from './department-editor.js';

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
    resourceTypeIds: [],
    employeeCard: false,
  },
  dictionary: null,
  sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

afterEach(cleanup);

/** Пикер подразделения (#437, #1195): предзаполнение и единая оболочка выбора. */
describe('DepartmentEditor (#437, #1195)', () => {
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

  it('выбор активного подразделения коммитит ссылку', () => {
    const onCommit = vi.fn();
    render(
      <DepartmentEditor
        definition={DEF}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подразделение' }));
    fireEvent.click(screen.getByRole('option', { name: 'Проектный отдел' }));

    expect(onCommit).toHaveBeenCalledWith(DEPT_ID, [
      expect.objectContaining({ kind: 'department', id: DEPT_ID, name: 'Проектный отдел' }),
    ]);
  });

  it('одиночный пикер подразделения позволяет очистить выбранное значение (#1919)', () => {
    const onCommit = vi.fn();
    render(
      <DepartmentEditor
        definition={DEF}
        value={DEPT_ID}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подразделение' }));
    fireEvent.click(screen.getByRole('button', { name: 'Очистить' }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
  });
});
