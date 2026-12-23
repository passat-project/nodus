// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Permission, ui, type CustomFieldDefinition, type DictionaryItem } from '@nodus/contracts';

import { useAuthStore } from '../../../../shared/auth-store.js';
import { FieldDialog } from './field-dialog.js';

const DICT = '50000000-0000-4000-8000-000000000002';
const ITEM_A = '50000000-0000-4000-8000-00000000000a';
const ITEM_B = '50000000-0000-4000-8000-00000000000b';

const fixtures = vi.hoisted(() => ({
  items: [
    {
      id: '50000000-0000-4000-8000-00000000000a',
      dictionaryId: '50000000-0000-4000-8000-000000000002',
      parentId: null,
      code: null,
      name: 'А',
      color: null,
      sortOrder: 0,
      isActive: true,
    },
    {
      id: '50000000-0000-4000-8000-00000000000b',
      dictionaryId: '50000000-0000-4000-8000-000000000002',
      parentId: null,
      code: null,
      name: 'Б',
      color: null,
      sortOrder: 1,
      isActive: true,
    },
  ] as DictionaryItem[],
}));

const spies = vi.hoisted(() => ({
  createField: vi.fn(),
  updateField: vi.fn(),
  setCompanyValue: vi.fn(),
  createDictionary: vi.fn(),
  commitOptionDrafts: vi.fn(),
  invalidateDictionaries: vi.fn(),
}));

vi.mock('../../../../shared/dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({ data: fixtures.items }),
  fetchDictionaryItems: vi.fn(),
}));

vi.mock('../../api/custom-fields-api.js', () => ({
  useCreateCustomField: () => ({ mutateAsync: spies.createField }),
  useUpdateCustomField: () => ({ mutateAsync: spies.updateField }),
  useSetCompanyValue: () => ({ mutateAsync: spies.setCompanyValue }),
}));

vi.mock('../../api/dictionaries-api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/dictionaries-api.js')>();
  return {
    ...actual,
    useCreateDictionary: () => ({ mutateAsync: spies.createDictionary }),
    commitOptionDrafts: spies.commitOptionDrafts,
    invalidateDictionaries: spies.invalidateDictionaries,
  };
});

// Форма тянет пикер мест и пикер типов; для списка они не нужны, а
// useFitCount требует ResizeObserver — подменяем пустышками.
vi.mock('./field-usage-picker.js', () => ({
  FieldUsagePicker: () => null,
}));

vi.mock('./field-settings.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./field-settings.js')>();
  return { ...actual, useDefaultCurrencyId: () => null };
});

const definition: CustomFieldDefinition = {
  id: '50000000-0000-4000-8000-000000000001',
  number: 1,
  type: 'enum',
  name: 'Вид',
  hint: null,
  settings: { dictionaryId: DICT },
  dictionary: { id: DICT, code: 'list-1', name: 'Вид', isSystem: false },
  defaultValue: { kind: 'static', value: ITEM_B },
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
  sortOrder: 0,
  createdAt: '2026-10-25T00:00:00.000Z',
  updatedAt: '2026-10-25T00:00:00.000Z',
};

function signIn(permissions: Permission[]) {
  useAuthStore.setState({
    status: 'authenticated',
    accessToken: null,
    user: {
      id: '99999999-9999-4999-8999-999999999999',
      email: 'admin@nodus.by',
      displayName: 'Администратор Системный',
      permissions,
    },
  });
}

let queryClient: QueryClient;

function renderDialog(permissions: Permission[]) {
  signIn(permissions);
  return render(
    <QueryClientProvider client={queryClient}>
      <FieldDialog
        mode={{ kind: 'edit', definition }}
        definitions={[definition]}
        canManage
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onOpenDefinition={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

function saveButton() {
  return screen.getByRole('button', { name: ui.customFields.dialog.save });
}

/** #491: окно атрибута-списка при разных правах — сервер требует
 *  `dictionary.manage` для вариантов, но умолчание атрибута остаётся
 *  настройкой `custom_field.manage`. */
describe('окно атрибута-списка: права на справочники (#491)', () => {
  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    spies.updateField.mockResolvedValue(undefined);
    spies.commitOptionDrafts.mockResolvedValue(
      new Map([
        [ITEM_A, ITEM_A],
        [ITEM_B, ITEM_B],
      ]),
    );
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    useAuthStore.setState({ status: 'unknown', accessToken: null, user: null });
    vi.clearAllMocks();
  });

  it('без dictionary.manage: варианты только для чтения, но умолчание менять можно', async () => {
    renderDialog([Permission.CUSTOM_FIELD_MANAGE]);

    expect(screen.getByText(ui.customFields.dialog.dictionaryReadOnly)).toBeTruthy();
    const optionInputs = screen.getAllByLabelText(ui.customFields.dialog.options);
    expect((optionInputs[0] as HTMLInputElement).disabled).toBe(true);

    const defaults = screen.getAllByRole('checkbox', {
      name: ui.customFields.dialog.optionDefault,
    });
    expect((defaults[0] as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(defaults[0]!);

    fireEvent.change(screen.getByLabelText(ui.customFields.dialog.name), {
      target: { value: 'Новое название' },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(1));
    expect(spies.updateField).toHaveBeenCalledWith({
      id: definition.id,
      body: {
        name: 'Новое название',
        defaultValue: { kind: 'static', value: ITEM_A },
      },
    });
    expect(spies.commitOptionDrafts).not.toHaveBeenCalled();
  });

  it('с dictionary.manage: варианты правятся через справочник', async () => {
    renderDialog([Permission.CUSTOM_FIELD_MANAGE, Permission.DICTIONARY_MANAGE]);

    expect(screen.queryByText(ui.customFields.dialog.dictionaryReadOnly)).toBeNull();
    const optionInputs = screen.getAllByLabelText(ui.customFields.dialog.options);
    expect((optionInputs[0] as HTMLInputElement).disabled).toBe(false);

    fireEvent.change(screen.getByLabelText(ui.customFields.dialog.name), {
      target: { value: 'Новое название' },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(1));
    expect(spies.commitOptionDrafts).toHaveBeenCalledTimes(1);
    expect(spies.commitOptionDrafts.mock.calls[0]?.[0]).toBe('list-1');
    expect(spies.invalidateDictionaries).toHaveBeenCalledTimes(1);
    expect(spies.updateField).toHaveBeenCalledWith({
      id: definition.id,
      body: { name: 'Новое название' },
    });
  });

  it('при ошибке updateField (409) инвалидирует справочник в finally и синхронизирует ID новых вариантов', async () => {
    const CREATED_ID = '50000000-0000-4000-8000-00000000000c';
    spies.commitOptionDrafts.mockImplementation(async (_code, _orig, drafts: { id: string }[]) => {
      const map = new Map<string, string>();
      for (const d of drafts) {
        if (d.id.startsWith('draft:')) map.set(d.id, CREATED_ID);
      }
      return map;
    });
    spies.updateField
      .mockRejectedValueOnce(new Error('409 conflict'))
      .mockResolvedValueOnce(undefined);

    renderDialog([Permission.CUSTOM_FIELD_MANAGE, Permission.DICTIONARY_MANAGE]);

    // Добавляем новый вариант и меняем имя, чтобы спровоцировать 409 на updateField.
    const addInput = screen.getByPlaceholderText(ui.customFields.dialog.optionPlaceholder);
    fireEvent.change(addInput, { target: { value: 'В' } });
    fireEvent.keyDown(addInput, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText(ui.customFields.dialog.name), {
      target: { value: 'Конфликтное имя' },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(1));
    // В finally справочники инвалидированы несмотря на падение updateField.
    expect(spies.invalidateDictionaries).toHaveBeenCalledTimes(1);

    // Исправляем имя и сохраняем повторно: новый вариант уже имеет серверный CREATED_ID (не draft:).
    fireEvent.change(screen.getByLabelText(ui.customFields.dialog.name), {
      target: { value: 'Уникальное имя' },
    });
    fireEvent.click(saveButton());

    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(2));
    const secondCallOriginal = spies.commitOptionDrafts.mock.calls[1]?.[1] as DictionaryItem[];
    const secondCallDrafts = spies.commitOptionDrafts.mock.calls[1]?.[2] as { id: string }[];
    expect(secondCallDrafts.some((opt) => opt.id.startsWith('draft:'))).toBe(false);
    expect(secondCallDrafts.map((opt) => opt.id)).toContain(CREATED_ID);
    expect(secondCallOriginal.map((opt) => opt.id)).toContain(CREATED_ID);
  });

  it('при ошибке updateField после commitOptionDrafts кнопка «Сохранить» остаётся активной для несохранённого defaultValue', async () => {
    const CREATED_ID = '50000000-0000-4000-8000-00000000000d';
    spies.commitOptionDrafts.mockImplementation(async (_code, _orig, drafts: { id: string }[]) => {
      const map = new Map<string, string>();
      for (const d of drafts) {
        if (d.id.startsWith('draft:')) map.set(d.id, CREATED_ID);
      }
      return map;
    });
    spies.updateField.mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce(undefined);

    renderDialog([Permission.CUSTOM_FIELD_MANAGE, Permission.DICTIONARY_MANAGE]);

    const addInput = screen.getByPlaceholderText(ui.customFields.dialog.optionPlaceholder);
    fireEvent.change(addInput, { target: { value: 'Новый по умолч.' } });
    fireEvent.keyDown(addInput, { key: 'Enter' });
    // Отмечаем только что добавленный вариант значением по умолчанию (других полей не трогаем).
    const defaultButtons = screen.getAllByRole('checkbox', {
      name: ui.customFields.dialog.optionDefault,
    });
    fireEvent.click(defaultButtons.at(-1)!);
    fireEvent.click(saveButton());

    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(1));
    // Кнопка «Сохранить» НЕ должна заблокироваться: defaultValue ещё не сохранён на сервере.
    expect((saveButton() as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(saveButton());
    await waitFor(() => expect(spies.updateField).toHaveBeenCalledTimes(2));
    expect(spies.updateField.mock.calls[1]?.[0]).toMatchObject({
      body: expect.objectContaining({ defaultValue: { kind: 'static', value: CREATED_ID } }),
    });
  });
});
