// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

vi.mock('../../ui/people-picker.js', () => ({
  PeoplePicker: ({
    children,
    footer,
    open,
    onOpenChange,
  }: {
    children: React.ReactNode;
    footer?: React.ReactNode;
    open?: boolean;
    onOpenChange?: (next: boolean) => void;
  }) => (
    <div>
      <div onClickCapture={() => onOpenChange?.(!open)}>{children}</div>
      {open ? <div data-testid="people-footer">{footer}</div> : null}
    </div>
  ),
}));

import { PeopleEditor } from './people-editor.js';

const DEF: CustomFieldDefinition = {
  id: '33333333-3333-4333-8333-333333333333',
  number: 5,
  name: 'Сотрудник',
  type: 'user',
  hint: null,
  settings: {},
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
  dictionary: null,
  sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

afterEach(cleanup);

/** Одиночный редактор сотрудника: очистка выбранного значения (#1919). */
describe('PeopleEditor: очистка значения (#1919)', () => {
  it('показывает кнопку «Очистить» при выбранном сотруднике и сбрасывает в null', () => {
    const onCommit = vi.fn();
    render(
      <PeopleEditor
        definition={DEF}
        value="u-1"
        refs={[{ kind: 'user', id: 'u-1', name: 'Иван Петров', avatarUrl: null, archived: false }]}
        disabled={false}
        variant="inline"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Сотрудник' }));
    fireEvent.click(screen.getByRole('button', { name: ui.customFields.multiPicker.clearAll }));
    expect(onCommit).toHaveBeenCalledWith(null, []);
  });

  it('скрывает кнопку «Очистить» при пустом значении или disabled', () => {
    const { rerender } = render(
      <PeopleEditor
        definition={DEF}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="inline"
        onCommit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сотрудник' }));
    expect(screen.queryByRole('button', { name: ui.customFields.multiPicker.clearAll })).toBeNull();

    rerender(
      <PeopleEditor
        definition={DEF}
        value="u-1"
        refs={[{ kind: 'user', id: 'u-1', name: 'Иван Петров', avatarUrl: null, archived: false }]}
        disabled={true}
        variant="inline"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: ui.customFields.multiPicker.clearAll })).toBeNull();
  });
});
