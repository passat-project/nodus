// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType } from '@nodus/contracts';
import { normalizeTypeConfig, Permission, ui } from '@nodus/contracts';

import { useAuthStore } from '../../../../shared/auth-store.js';

const updateConfigMock = vi.hoisted(() => vi.fn());

vi.mock('../../../../shared/api-client.js', () => ({
  api: vi.fn(async () => ({ projectTypes: [], projects: [] })),
}));
vi.mock('../editor/panel/type-settings-access.js', () => ({
  TypeAccessSection: (props: { readOnly: boolean }) => (
    <div data-testid="access-section" data-read-only={props.readOnly ? 'yes' : 'no'} />
  ),
}));
vi.mock('../editor/panel/type-settings-card.js', () => ({
  TypeBlocksSection: (props: { readOnly: boolean }) => (
    <div data-testid="blocks-section" data-read-only={props.readOnly ? 'yes' : 'no'} />
  ),
  TypeRoleLabelsSection: (props: { readOnly: boolean }) => (
    <div data-testid="roles-section" data-read-only={props.readOnly ? 'yes' : 'no'} />
  ),
}));
vi.mock('../../../../shared/card-tabs/card-default-tabs-editor.js', () => ({
  CardDefaultTabsEditor: (props: {
    hostKind: string;
    readOnly?: boolean;
    onChange: (next: unknown[]) => void;
  }) => (
    <div
      data-testid="default-tabs-section"
      data-host={props.hostKind}
      data-read-only={props.readOnly ? 'yes' : 'no'}
    >
      <button type="button" onClick={() => props.onChange([])}>
        save-default-tabs
      </button>
    </div>
  ),
}));
vi.mock('../../api/automation-api.js', () => ({
  useUpdateProcessType: vi.fn(() => ({ mutate: vi.fn() })),
  useArchiveProcessType: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useUpdateProcessTypeConfig: vi.fn(() => ({ mutate: updateConfigMock })),
}));
vi.mock('../../../../shared/api/process-types-api.js', () => ({
  useUpdateTypeCreation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));
vi.mock('../../../../shared/api/node-kinds.js', () => ({
  useNodeKinds: () => ({ data: [] }),
}));

import { ProcessTypeSettingsDialog } from './process-type-settings-dialog.js';

const TYPE = {
  id: 't1',
  code: 't1',
  name: 'Задание смежнику',
  category: 'task',
  direction: null,
  icon: 'square-check',
  color: 'neutral',
  description: 'Описание',
  creatable: true,
  isSystem: false,
  sortOrder: 0,
  archivedAt: null,
  workflowId: 'wf-1',
  config: normalizeTypeConfig({
    creation: { excludedProjectTypeIds: [], folderKindId: null, withoutProject: false },
  }),
  viewer: { canView: true, canCreate: true },
  numbering: null,
} as unknown as ProcessType;

const openSection = (label: string) =>
  fireEvent.click(
    within(screen.getByRole('tablist', { name: ui.common.sections })).getByRole('tab', {
      name: label,
    }),
  );

beforeEach(() => {
  useAuthStore.setState({ user: { id: 'u-emp', permissions: [] } as never });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: null });
});

describe('ProcessTypeSettingsDialog — защита прав I8 (W3-10-1, #1920)', () => {
  it('без права `workflow.manage` скрывает архивацию и переводит все разделы в read-only', () => {
    render(<ProcessTypeSettingsDialog type={TYPE} onClose={vi.fn()} />);

    expect(screen.queryByRole('button', { name: ui.common.typeSettings.archive })).toBeNull();
    expect(screen.getByLabelText(ui.automation.fieldName).hasAttribute('disabled')).toBe(true);
    expect(screen.getByLabelText(ui.automation.fieldDescription).hasAttribute('disabled')).toBe(
      true,
    );

    openSection(ui.automation.entry.settingsSectionPlacement);
    expect(
      screen
        .getByRole('switch', { name: ui.automation.creationScope.withoutProject })
        .hasAttribute('disabled'),
    ).toBe(true);

    openSection(ui.automation.typeSettings.sections.access);
    expect(screen.getByTestId('access-section').dataset.readOnly).toBe('yes');
    openSection(ui.automation.entry.settingsSectionCard);
    expect(screen.getByTestId('blocks-section').dataset.readOnly).toBe('yes');
    openSection(ui.cardSourceTabs.sectionTitle);
    expect(screen.getByTestId('default-tabs-section').dataset.readOnly).toBe('yes');
    openSection(ui.automation.entry.settingsSectionRoles);
    expect(screen.getByTestId('roles-section').dataset.readOnly).toBe('yes');
  });

  it('письмо при наличии `workflow.manage`: системные поля только чтение, вкладки редактируются', () => {
    useAuthStore.setState({
      user: { id: 'u-admin', permissions: [Permission.WORKFLOW_MANAGE] } as never,
    });
    const letterType = {
      ...TYPE,
      id: 'l1',
      name: 'Входящее письмо',
      category: 'letter',
      icon: 'file-text',
      numbering: { seriesId: '33333333-3333-4333-8333-333333333333', prefix: 'Вх', reset: 'year' },
    } as unknown as ProcessType;
    render(<ProcessTypeSettingsDialog type={letterType} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog').textContent).toContain(ui.common.typeSettings.title.letter);
    openSection(ui.cardSourceTabs.sectionTitle);
    const tabsEditor = screen.getByTestId('default-tabs-section');
    expect(tabsEditor.dataset.host).toBe('letter');
    expect(tabsEditor.dataset.readOnly).toBe('no');
    fireEvent.click(screen.getByRole('button', { name: 'save-default-tabs' }));
    expect(updateConfigMock).toHaveBeenCalledWith({ defaultTabs: [] });

    openSection(ui.automation.entry.settingsSectionMain);
    expect(screen.getByLabelText(ui.automation.fieldName).hasAttribute('disabled')).toBe(true);
    openSection(ui.automation.typeSettings.sections.numbering);
    expect(screen.getByText('Вх-ГГГГ/N')).toBeTruthy();
  });
});
