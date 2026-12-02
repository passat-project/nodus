// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type ProcessType } from '@nodus/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TypeAccessSection } from './type-settings-access.js';

const mutateConfig = vi.fn();
const mutateType = vi.fn();

vi.mock('../../../api/automation-api.js', () => ({
  useUpdateProcessTypeConfig: () => ({ mutate: mutateConfig }),
  useUpdateProcessType: () => ({ mutate: mutateType }),
}));

const HR_ROLE_ID = '11111111-1111-4111-8111-111111111111';

vi.mock('../../../../../shared/api/roles.js', () => ({
  useRoles: () => ({
    data: [{ id: HR_ROLE_ID, name: 'Кадры', code: null, isSystem: false, permissions: [] }],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

const BASE_TYPE: ProcessType = {
  id: 'type-overtime',
  code: 'custom-overtime',
  name: 'Переработка',
  category: 'task',
  direction: null,
  workflowId: 'wf-1',
  description: '',
  icon: 'calendar-clock',
  color: 'warning',
  creatable: true,
  isSystem: false,
  sortOrder: 1,
  archivedAt: null,
  config: {
    card: { hiddenBlocks: [], roleLabels: {} },
    access: {
      view: null,
      create: null,
      taskVisibility: 'project',
      taskVisibilityRoles: [],
    },
    creation: {
      excludedProjectTypeIds: [],
      folderKindId: null,
      withoutProject: true,
    },
  },
  creationForm: { fields: [], chips: [] },
  numbering: null,
  viewer: { canView: true, canCreate: true },
};

describe('TypeAccessSection — видимость задач по типу (#437)', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    mutateConfig.mockReset();
    mutateType.mockReset();
  });

  it('переключает видимость задач на restricted и добавляет/снимает роль доступа', () => {
    render(<TypeAccessSection type={BASE_TYPE} readOnly={false} />);
    const restrictedBtn = screen.getByRole('radio', {
      name: new RegExp(ui.automation.typeSettings.access.taskVisibilityRestricted),
    });
    fireEvent.click(restrictedBtn);
    expect(mutateConfig).toHaveBeenCalledWith({
      access: expect.objectContaining({
        taskVisibility: 'restricted',
        taskVisibilityRoles: [],
      }),
    });

    cleanup();
    const restrictedType: ProcessType = {
      ...BASE_TYPE,
      config: {
        ...BASE_TYPE.config,
        access: {
          ...BASE_TYPE.config.access,
          taskVisibility: 'restricted',
          taskVisibilityRoles: [HR_ROLE_ID],
        },
      },
    };
    render(<TypeAccessSection type={restrictedType} readOnly={false} />);
    const removeRoleBtn = screen.getByRole('button', { name: `${ui.common.remove}: Кадры` });
    fireEvent.click(removeRoleBtn);
    expect(mutateConfig).toHaveBeenCalledWith({
      access: expect.objectContaining({
        taskVisibility: 'restricted',
        taskVisibilityRoles: [],
      }),
    });
  });
});
