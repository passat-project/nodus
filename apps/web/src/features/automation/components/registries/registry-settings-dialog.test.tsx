// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CustomFieldDefinition,
  type Registry,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  updateMutateAsync: vi.fn(),
  archiveMutateAsync: vi.fn(),
  restoreMutateAsync: vi.fn(),
  apiMock: vi.fn(),
  allDefinitions: [] as CustomFieldDefinition[],
}));

vi.mock('../../../../shared/registries/api/registries-api.js', () => ({
  registryKeys: { all: ['registries'] },
  useUpdateRegistry: () => ({ mutateAsync: mocks.updateMutateAsync, isPending: false }),
  useArchiveRegistry: () => ({ mutateAsync: mocks.archiveMutateAsync, isPending: false }),
  useRestoreRegistry: () => ({ mutateAsync: mocks.restoreMutateAsync, isPending: false }),
}));

vi.mock('../../../../shared/custom-fields/use-can-manage-fields.js', () => ({
  useCanManageFields: () => true,
}));

vi.mock('../../../../shared/api-client.js', () => ({
  api: mocks.apiMock,
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  customFieldsKeys: { all: ['custom-fields'] },
  useCustomFieldDefinitions: () => ({ data: mocks.allDefinitions }),
}));

vi.mock('./registry-access-editor.js', () => ({
  RegistryAccessEditor: () => <div data-testid="access-editor" />,
}));

import { RegistrySettingsDialog } from './registry-settings-dialog.js';

beforeAll(() => {
  if (typeof Element !== 'undefined') {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.scrollIntoView = () => {};
  }
});

const REG_ID = '11111111-1111-4111-8111-111111111111';
const BOUND_ID = '22222222-2222-4222-8222-222222222222';
const FREE_ID = '33333333-3333-4333-8333-333333333333';
const EMPTY_RULE = { mode: 'all' as const, roleIds: [], departmentIds: [], userIds: [] };

/** Заготовка определения атрибута для списка доступных и подключённых колонок. */
function makeDef(id: string, name: string, bound: boolean): CustomFieldDefinition {
  return {
    id,
    number: bound ? 1 : 2,
    type: 'text',
    name,
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: { ...EMPTY_CUSTOM_FIELD_BINDINGS, registryIds: bound ? [REG_ID] : [] },
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

const REGISTRY_FIXTURE: Registry = {
  id: REG_ID,
  name: 'Журнал событий',
  description: 'Исходное описание',
  icon: null,
  color: null,
  titleFieldId: null,
  access: { view: EMPTY_RULE, create: EMPTY_RULE, edit: EMPTY_RULE, delete: EMPTY_RULE },
  form: { fields: [] },
  archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  viewer: { canView: true, canCreate: true, canEdit: true, canDelete: true, canManage: true },
};

/** Рендерит диалог настроек внутри изолированного QueryClientProvider. */
function renderDialog(registry: Registry = REGISTRY_FIXTURE, bound: CustomFieldDefinition[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const result = render(
    <QueryClientProvider client={client}>
      <RegistrySettingsDialog open registry={registry} boundDefinitions={bound} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { ...result, onClose };
}

afterEach(() => {
  cleanup();
  mocks.updateMutateAsync.mockReset();
  mocks.archiveMutateAsync.mockReset();
  mocks.restoreMutateAsync.mockReset();
  mocks.apiMock.mockReset();
  mocks.allDefinitions = [];
});

describe('RegistrySettingsDialog, RegistryFormEditor и RegistryColumnsEditor (#636)', () => {
  it('проверяет пустое имя и сохраняет обновлённые название, описание и форму', async () => {
    mocks.updateMutateAsync.mockResolvedValueOnce(REGISTRY_FIXTURE);
    const { onClose } = renderDialog();

    const nameInput = screen.getByLabelText(ui.registries.nameLabel);
    fireEvent.change(nameInput, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    expect(screen.getByText(ui.registries.namePlaceholder)).toBeTruthy();
    expect(mocks.updateMutateAsync).not.toHaveBeenCalled();

    fireEvent.change(nameInput, { target: { value: 'Новое имя' } });
    fireEvent.change(screen.getByLabelText(ui.registries.descriptionLabel), {
      target: { value: 'Новое описание' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));

    await waitFor(() => {
      expect(mocks.updateMutateAsync).toHaveBeenCalledWith({
        id: REG_ID,
        body: {
          name: 'Новое имя',
          description: 'Новое описание',
          titleFieldId: null,
          appendOnly: false,
          access: REGISTRY_FIXTURE.access,
          form: { fields: [] },
        },
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('архивирует активный реестр и восстанавливает архивный', async () => {
    mocks.archiveMutateAsync.mockResolvedValueOnce(REGISTRY_FIXTURE);
    mocks.restoreMutateAsync.mockResolvedValueOnce(REGISTRY_FIXTURE);

    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: ui.registries.archive }));
    await waitFor(() => expect(mocks.archiveMutateAsync).toHaveBeenCalledWith(REG_ID));

    cleanup();
    renderDialog({ ...REGISTRY_FIXTURE, archivedAt: '2026-02-01T00:00:00.000Z' });
    fireEvent.click(screen.getByRole('button', { name: ui.registries.restore }));
    await waitFor(() => expect(mocks.restoreMutateAsync).toHaveBeenCalledWith(REG_ID));
  });

  it('открывает встроенный редактор формы, добавляет колонку из палитры и сохраняет', async () => {
    const boundDef = makeDef(BOUND_ID, 'Код документа', true);
    mocks.updateMutateAsync.mockResolvedValueOnce(REGISTRY_FIXTURE);
    renderDialog(REGISTRY_FIXTURE, [boundDef]);

    fireEvent.click(screen.getByRole('button', { name: ui.registries.sections.form }));
    // Сразу видна палитра «Добавить в окно» и кнопка добавления колонки без промежуточного диалога.
    expect(screen.getByText(ui.forms.builder.tray)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Код документа' }));

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => {
      expect(mocks.updateMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          id: REG_ID,
          body: expect.objectContaining({
            form: {
              fields: [expect.objectContaining({ fieldId: BOUND_ID })],
            },
          }),
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: ui.registries.sections.access }));
    expect(screen.getByTestId('access-editor')).toBeTruthy();
  });

  it('подключает новую и отключает привязанную колонку на вкладке «Колонки»', async () => {
    const boundDef = makeDef(BOUND_ID, 'Название', true);
    const freeDef = makeDef(FREE_ID, 'Категория', false);
    mocks.allDefinitions = [boundDef, freeDef];
    mocks.apiMock.mockResolvedValue({});

    renderDialog(REGISTRY_FIXTURE, [boundDef]);

    fireEvent.click(screen.getByRole('button', { name: ui.registries.sections.columns }));
    expect(screen.getByText('Название')).toBeTruthy();

    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(screen.getByRole('option', { name: /Категория/ }));
    fireEvent.click(screen.getByRole('button', { name: ui.common.add }));

    await waitFor(() => {
      expect(mocks.apiMock).toHaveBeenCalledWith(
        `/custom-fields/definitions/${FREE_ID}/bindings/registry-kind/${REG_ID}`,
        { method: 'PUT' },
      );
    });

    fireEvent.click(screen.getByTitle(ui.registries.columns.disconnect));
    await waitFor(() => {
      expect(mocks.apiMock).toHaveBeenCalledWith(
        `/custom-fields/definitions/${BOUND_ID}/bindings/registry-kind/${REG_ID}`,
        { method: 'DELETE' },
      );
    });
  });

  it('W1-08-3 (#1920): отвязка колонки очищает ссылку `field:<id>` в форме и titleFieldId перед сохранением', async () => {
    const boundDef = makeDef(BOUND_ID, 'Название', true);
    mocks.allDefinitions = [boundDef];
    mocks.apiMock.mockResolvedValue({});
    mocks.updateMutateAsync.mockResolvedValueOnce(REGISTRY_FIXTURE);

    renderDialog(
      {
        ...REGISTRY_FIXTURE,
        titleFieldId: BOUND_ID,
        form: {
          fields: [{ fieldId: BOUND_ID, state: 'optional', label: null }],
        },
      },
      [boundDef],
    );

    fireEvent.click(screen.getByRole('button', { name: ui.registries.sections.columns }));
    fireEvent.click(screen.getByTitle(ui.registries.columns.disconnect));
    await waitFor(() => {
      expect(mocks.apiMock).toHaveBeenCalledWith(
        `/custom-fields/definitions/${BOUND_ID}/bindings/registry-kind/${REG_ID}`,
        { method: 'DELETE' },
      );
    });

    fireEvent.click(screen.getByRole('button', { name: ui.common.save }));
    await waitFor(() => {
      expect(mocks.updateMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          id: REG_ID,
          body: expect.objectContaining({
            titleFieldId: null,
            form: { fields: [] },
          }),
        }),
      );
    });
  });
});
