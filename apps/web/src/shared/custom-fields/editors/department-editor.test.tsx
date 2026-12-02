// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

const departments = vi.hoisted(() => [
  { id: 'd-1', name: 'Управление', depth: 0, isActive: true },
  { id: 'd-2', name: 'Проектный отдел', depth: 1, isActive: true },
  { id: 'd-3', name: 'Архив', depth: 1, isActive: false },
]);

vi.mock('../../api/departments-list.js', () => ({
  useDepartmentsList: () => departments,
}));

import { DepartmentEditor } from './department-editor.js';

const definition = {
  id: 'f-dep',
  type: 'department',
  name: 'Подразделение',
} as CustomFieldDefinition;

afterEach(cleanup);

/** Пикер подразделения (#1195): единая оболочка, выбор активного узла. */
describe('DepartmentEditor (#1195)', () => {
  it('выбор активного подразделения коммитит ссылку', () => {
    const onCommit = vi.fn();
    render(
      <DepartmentEditor
        definition={definition}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Подразделение' }));
    fireEvent.click(screen.getByRole('button', { name: 'Проектный отдел' }));

    expect(onCommit).toHaveBeenCalledWith('d-2', [
      expect.objectContaining({ kind: 'department', id: 'd-2', name: 'Проектный отдел' }),
    ]);
  });
});
