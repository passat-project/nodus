// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type RegistryAccess } from '@nodus/contracts';

import { RegistryAccessEditor } from './registry-access-editor.js';

vi.mock('../../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: 'role-1', name: 'Настройщик' }] }),
}));
vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dept-1', name: 'Отдел ПТО' }],
}));
vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({ data: { items: [{ id: 'user-1', displayName: 'Иванов И.И.' }] } }),
}));

afterEach(() => {
  cleanup();
});

const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

const BASE_ACCESS: RegistryAccess = {
  view: EMPTY_RULE,
  create: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: [] },
  edit: EMPTY_RULE,
  void: EMPTY_RULE,
};

describe('RegistryAccessEditor (#636)', () => {
  it('в режиме appendOnly блокирует настройку edit и показывает пояснение', () => {
    const onChange = vi.fn();
    render(<RegistryAccessEditor access={BASE_ACCESS} appendOnly onChange={onChange} />);

    expect(screen.getByText(ui.registries.access.editDisabledAppendOnly)).toBeTruthy();
    expect(screen.getByText(ui.registries.access.view)).toBeTruthy();
  });

  it('для restricted-операции показывает чеклисты ролей, подразделений и сотрудников и переключает id', () => {
    const onChange = vi.fn();
    render(<RegistryAccessEditor access={BASE_ACCESS} appendOnly={false} onChange={onChange} />);

    fireEvent.click(screen.getByText('Настройщик'));
    expect(onChange).toHaveBeenCalledWith({
      ...BASE_ACCESS,
      create: {
        ...BASE_ACCESS.create,
        roleIds: ['role-1'],
      },
    });
  });
});
