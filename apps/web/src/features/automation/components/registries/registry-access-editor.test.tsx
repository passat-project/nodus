// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui, type RegistryAccess } from '@nodus/contracts';

import { RegistryAccessEditor } from './registry-access-editor.js';
import {
  applyEveryoneFlags,
  applySubjectFlags,
  describeGrantLevel,
  extractAccessSubjects,
  getEveryoneFlags,
  presetToFlags,
  removeAccessSubject,
} from './registry-access-model.js';

vi.mock('../../../../shared/api/roles.js', () => ({
  useRoles: () => ({ data: [{ id: 'role-1', name: 'Настройщик' }] }),
}));
vi.mock('../../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [{ id: 'dept-1', name: 'Отдел ПТО', depth: 0, isActive: true }],
}));
vi.mock('../../../../shared/api/users-list.js', () => ({
  useActiveUsersList: () => ({
    data: {
      items: [
        {
          id: 'user-1',
          displayName: 'Иванов Иван Иванович',
          avatarUrl: null,
          positionName: 'ГИП',
          email: 'ivanov@nodus.by',
        },
      ],
    },
  }),
}));

afterEach(() => {
  cleanup();
});

const ALL_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };
const RESTRICTED_EMPTY = {
  mode: 'restricted' as const,
  roleIds: [],
  departmentIds: [],
  userIds: [],
};

const VIEW_ALL_ACCESS: RegistryAccess = {
  view: ALL_RULE,
  create: RESTRICTED_EMPTY,
  edit: RESTRICTED_EMPTY,
  delete: RESTRICTED_EMPTY,
};

describe('registry-access-model (#636)', () => {
  it('сохраняет видимость существующим субъектам при закрытии общего просмотра', () => {
    const start: RegistryAccess = {
      view: ALL_RULE,
      create: { mode: 'restricted', roleIds: ['role-1'], departmentIds: [], userIds: ['user-1'] },
      edit: RESTRICTED_EMPTY,
      delete: RESTRICTED_EMPTY,
    };

    const next = applyEveryoneFlags(start, presetToFlags('none'));

    expect(next.view.mode).toBe('restricted');
    expect(next.view.roleIds).toEqual(['role-1']);
    expect(next.view.userIds).toEqual(['user-1']);
    expect(next.create.roleIds).toEqual(['role-1']);
  });

  it('автоматически добавляет просмотр субъекту при выдаче добавления в закрытом реестре', () => {
    const closed: RegistryAccess = {
      view: RESTRICTED_EMPTY,
      create: RESTRICTED_EMPTY,
      edit: RESTRICTED_EMPTY,
      delete: RESTRICTED_EMPTY,
    };

    const next = applySubjectFlags(closed, 'department', 'dept-1', {
      view: false,
      create: true,
      edit: false,
      delete: false,
      annul: false,
    });

    expect(next.view.departmentIds).toEqual(['dept-1']);
    expect(next.create.departmentIds).toEqual(['dept-1']);
    expect(extractAccessSubjects(next)).toHaveLength(1);
  });

  it('поддерживает отдельное право аннулирования строк (annul)', () => {
    const next = applySubjectFlags(VIEW_ALL_ACCESS, 'role', 'role-1', {
      view: true,
      create: false,
      edit: false,
      delete: false,
      annul: true,
    });
    expect(next.annul?.roleIds).toEqual(['role-1']);
    const subjects = extractAccessSubjects(next);
    expect(subjects).toHaveLength(1);
    expect(describeGrantLevel(subjects[0]!.effectiveFlags)).toBe('Просмотр, Аннулирование');
  });

  it('удаляет субъект из всех правил доступа и корректно подписывает нестандартные комбинации', () => {
    const withDelete: RegistryAccess = {
      view: { mode: 'restricted', roleIds: ['role-1'], departmentIds: [], userIds: [] },
      create: RESTRICTED_EMPTY,
      edit: RESTRICTED_EMPTY,
      delete: { mode: 'restricted', roleIds: ['role-1'], departmentIds: [], userIds: [] },
    };

    const subjects = extractAccessSubjects(withDelete);
    expect(describeGrantLevel(subjects[0]!.effectiveFlags)).toBe('Просмотр, Удаление');

    const cleaned = removeAccessSubject(withDelete, 'role', 'role-1');
    expect(extractAccessSubjects(cleaned)).toEqual([]);
    expect(getEveryoneFlags(cleaned).view).toBe(false);
  });
});

describe('RegistryAccessEditor (#636)', () => {
  it('показывает общий доступ и пустой список особых прав', () => {
    const onChange = vi.fn();
    render(<RegistryAccessEditor access={VIEW_ALL_ACCESS} onChange={onChange} />);

    expect(screen.getByText(ui.registries.access.everyoneTitle)).toBeTruthy();
    expect(screen.getByText(ui.registries.access.emptyGrants)).toBeTruthy();
  });

  it('добавляет роль через единый пикер с уровнем выше общего доступа', () => {
    const onChange = vi.fn();
    render(<RegistryAccessEditor access={VIEW_ALL_ACCESS} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: ui.registries.access.addGrant }));
    fireEvent.click(screen.getByText('Настройщик'));

    expect(onChange).toHaveBeenCalledWith({
      ...VIEW_ALL_ACCESS,
      create: {
        ...RESTRICTED_EMPTY,
        roleIds: ['role-1'],
      },
    });
  });

  it('отображает выданных субъектов компактными строками и удаляет их по клику', () => {
    const onChange = vi.fn();
    const withGrants: RegistryAccess = {
      view: ALL_RULE,
      create: { mode: 'restricted', roleIds: ['role-1'], departmentIds: ['dept-1'], userIds: [] },
      edit: { mode: 'restricted', roleIds: [], departmentIds: [], userIds: ['user-1'] },
      delete: RESTRICTED_EMPTY,
    };

    render(<RegistryAccessEditor access={withGrants} onChange={onChange} />);

    expect(screen.getByText('Настройщик')).toBeTruthy();
    expect(screen.getByText('Отдел ПТО')).toBeTruthy();
    expect(screen.getByText('Иванов Иван')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: `${ui.registries.access.removeGrant}: Настройщик` }),
    );
    expect(onChange).toHaveBeenCalledWith({
      ...withGrants,
      create: {
        ...withGrants.create,
        roleIds: [],
      },
    });
  });
});
