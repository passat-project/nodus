// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';

import { LinkEditor } from './link-editor.js';
import { NumberEditor } from './number-editor.js';

vi.mock('../../dictionaries/queries.js', () => ({
  useDictionaryItems: () => ({
    data: [{ id: 'curr-byn', code: 'BYN', name: 'BYN', isActive: true }],
  }),
}));

/**
 * #815: форма приглашения отключает автофокус кастомных редакторов — иначе
 * последний из многих атрибутов уводит скролл формы вниз. Остальные формы
 * (карточка, окно атрибута) сохраняют прежний автофокус.
 */

const DEFINITION: CustomFieldDefinition = {
  id: '00000000-0000-4000-9000-000000000041',
  number: 201,
  type: 'number',
  name: 'Количество',
  hint: null,
  settings: { precision: 0 },
  dictionary: null,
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
    employeeCard: true,
  },
  requiredOnInvite: true,
  sortOrder: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const LINK_DEFINITION: CustomFieldDefinition = {
  ...DEFINITION,
  id: '00000000-0000-4000-9000-000000000042',
  number: 202,
  type: 'link',
  name: 'Ссылка',
  settings: {},
};

function editor(autoFocus?: boolean) {
  return (
    <NumberEditor
      definition={DEFINITION}
      value={undefined}
      refs={[]}
      disabled={false}
      variant="form"
      autoFocus={autoFocus}
      onCommit={vi.fn()}
    />
  );
}

function linkEditor(autoFocus?: boolean) {
  return (
    <LinkEditor
      definition={LINK_DEFINITION}
      value={undefined}
      refs={[]}
      disabled={false}
      variant="form"
      autoFocus={autoFocus}
      onCommit={vi.fn()}
    />
  );
}

afterEach(cleanup);

describe('NumberEditor autoFocus (#815)', () => {
  it('autoFocus=false не забирает фокус при монтировании', () => {
    render(editor(false));
    const input = screen.getByLabelText(DEFINITION.name);
    expect(document.activeElement).not.toBe(input);
  });

  it('по умолчанию форма фокусирует поле', async () => {
    render(editor());
    const input = screen.getByLabelText(DEFINITION.name);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('LinkEditor: autoFocus=false не забирает фокус, по умолчанию — фокусирует', async () => {
    render(linkEditor(false));
    const input = screen.getByLabelText(LINK_DEFINITION.name);
    expect(document.activeElement).not.toBe(input);
    cleanup();
    render(linkEditor());
    const focused = screen.getByLabelText(LINK_DEFINITION.name);
    await waitFor(() => expect(document.activeElement).toBe(focused));
  });

  it('commitOnChange: NumberEditor (число и деньги) коммитит при вводе и сбрасывает на невалидном/пустом', () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <NumberEditor
        definition={DEFINITION}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        autoFocus={false}
        commitOnChange
        onCommit={onCommit}
      />,
    );
    const input = screen.getByLabelText(DEFINITION.name);
    fireEvent.change(input, { target: { value: '42' } });
    expect(onCommit).toHaveBeenLastCalledWith(42);

    rerender(
      <NumberEditor
        definition={DEFINITION}
        value={42}
        refs={[]}
        disabled={false}
        variant="form"
        autoFocus={false}
        commitOnChange
        onCommit={onCommit}
      />,
    );
    fireEvent.change(input, { target: { value: 'abc' } });
    expect(onCommit).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: '' } });
    expect(onCommit).toHaveBeenLastCalledWith(null);

    cleanup();
    const onMoneyCommit = vi.fn();
    const moneyDef: CustomFieldDefinition = {
      ...DEFINITION,
      type: 'money',
      name: 'Оклад',
      settings: { currencyId: 'curr-byn' },
    };
    render(
      <NumberEditor
        definition={moneyDef}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        autoFocus={false}
        commitOnChange
        onCommit={onMoneyCommit}
      />,
    );
    fireEvent.change(screen.getByLabelText('Оклад'), { target: { value: '1500' } });
    expect(onMoneyCommit).toHaveBeenLastCalledWith({ amount: 1500, currencyId: 'curr-byn' });
  });

  it('commitOnChange: LinkEditor коммитит валидную ссылку при вводе и сбрасывает при очистке/ошибке', () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <LinkEditor
        definition={LINK_DEFINITION}
        value={undefined}
        refs={[]}
        disabled={false}
        variant="form"
        autoFocus={false}
        commitOnChange
        onCommit={onCommit}
      />,
    );
    const input = screen.getByLabelText(LINK_DEFINITION.name);
    fireEvent.change(input, { target: { value: 'https://nodus.by' } });
    expect(onCommit).toHaveBeenLastCalledWith('https://nodus.by');

    rerender(
      <LinkEditor
        definition={LINK_DEFINITION}
        value="https://nodus.by"
        refs={[]}
        disabled={false}
        variant="form"
        autoFocus={false}
        commitOnChange
        onCommit={onCommit}
      />,
    );
    fireEvent.change(input, { target: { value: 'не-ссылка' } });
    expect(onCommit).toHaveBeenLastCalledWith(null);
    fireEvent.change(input, { target: { value: '' } });
    expect(onCommit).toHaveBeenLastCalledWith(null);
  });
});
