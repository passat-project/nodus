// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_CUSTOM_FIELD_BINDINGS,
  ui,
  type CustomFieldDefinition,
  type RegistryRowLookupItem,
} from '@nodus/contracts';

const mocks = vi.hoisted(() => ({
  items: [] as RegistryRowLookupItem[],
  isFetching: false,
  lookupSpy: vi.fn(),
}));

vi.mock('../../lib/use-debounced-value.js', () => ({
  useDebouncedValue: (value: string) => value,
}));

vi.mock('../api/registries-api.js', () => ({
  useRegistryRowLookup: (
    registryId: string | null | undefined,
    search: string,
    opts?: { enabled?: boolean },
  ) => {
    mocks.lookupSpy(registryId, search, opts);
    return {
      data: { items: mocks.items },
      isFetching: mocks.isFetching,
    };
  },
}));

import { RegistryRowEditor } from './registry-row-picker.js';

const REG_ID = '11111111-1111-4111-8111-111111111111';
const ROW_A = '22222222-2222-4222-8222-222222222222';
const ROW_B = '33333333-3333-4333-8333-333333333333';

const DEF_FIXTURE: CustomFieldDefinition = {
  id: '44444444-4444-4444-8444-444444444444',
  number: 1,
  type: 'registry_row',
  name: 'Связанная запись',
  hint: null,
  settings: { registryId: REG_ID },
  dictionary: null,
  defaultValue: null,
  defaultRefs: [],
  reportIndexed: false,
  isCompany: false,
  companyValue: null,
  bindings: EMPTY_CUSTOM_FIELD_BINDINGS,
  sortOrder: 1,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  mocks.items = [
    { id: ROW_A, registryId: REG_ID, label: 'Запись №1', subtitle: 'Дополнительное описание' },
    { id: ROW_B, registryId: REG_ID, label: 'Запись №2', subtitle: null },
  ];
  mocks.isFetching = false;
});

afterEach(() => {
  cleanup();
  mocks.lookupSpy.mockReset();
});

describe('RegistryRowEditor (#636)', () => {
  it('ищет строки по вводу и выбирает строку с передачей customFieldRef', () => {
    const onCommit = vi.fn();
    render(
      <RegistryRowEditor
        definition={DEF_FIXTURE}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Связанная запись' }));
    const searchInput = screen.getByRole('textbox', { name: ui.common.search });
    fireEvent.change(searchInput, { target: { value: ' №1 ' } });

    expect(mocks.lookupSpy).toHaveBeenLastCalledWith(REG_ID, '№1', { enabled: true });

    fireEvent.click(screen.getByText('Запись №1'));
    expect(onCommit).toHaveBeenCalledWith(ROW_A, [
      {
        kind: 'registry_row',
        id: ROW_A,
        name: 'Запись №1',
        avatarUrl: null,
        archived: false,
        color: null,
      },
    ]);
  });

  it('позволяет очистить выбранное значение и корректно показывает пустое состояние', () => {
    const onCommit = vi.fn();
    render(
      <RegistryRowEditor
        definition={DEF_FIXTURE}
        value={ROW_A}
        refs={[
          {
            kind: 'registry_row',
            id: ROW_A,
            name: 'Запись №1',
            avatarUrl: null,
            archived: false,
            color: null,
          },
        ]}
        disabled={false}
        variant="form"
        onCommit={onCommit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Связанная запись' }));
    fireEvent.click(screen.getByText(ui.registries.picker.clear));
    expect(onCommit).toHaveBeenCalledWith(null, []);

    mocks.items = [];
    fireEvent.click(screen.getByRole('button', { name: 'Связанная запись' }));
    expect(screen.getByText(ui.registries.picker.empty)).toBeTruthy();
  });

  it('блокирует триггер при disabled=true или отсутствии registryId', () => {
    const { rerender } = render(
      <RegistryRowEditor
        definition={DEF_FIXTURE}
        value={undefined}
        refs={[]}
        disabled
        variant="form"
        onCommit={vi.fn()}
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Связанная запись' }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);

    rerender(
      <RegistryRowEditor
        definition={{ ...DEF_FIXTURE, settings: {} }}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        onCommit={vi.fn()}
      />,
    );

    expect(
      (screen.getByRole('button', { name: 'Связанная запись' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
