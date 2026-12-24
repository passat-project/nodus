// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { SignerField } from './signer-field.js';

if (typeof globalThis.ResizeObserver === 'undefined') {
  /** Заглушка ResizeObserver для jsdom (Radix Popover). */
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const addContactMutate = vi.fn();

vi.mock('../../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({
    data: { id: 'cp-1', contactPersons: [] },
  }),
}));

vi.mock('../../../../shared/counterparties/mutations.js', () => ({
  useAddContactPerson: () => ({ mutate: addContactMutate, isPending: false }),
}));

vi.mock('../../../../shared/counterparties/use-crm-permissions.js', () => ({
  useCanManageCounterparties: () => true,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('SignerField (W2-31)', () => {
  it('не всплывает submit создания подписанта к родительской форме диалога', () => {
    const parentSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={parentSubmit}>
        <SignerField counterpartyId="cp-1" value={null} onChange={vi.fn()} />
      </form>,
    );

    // Открываем поповер и переходим в режим создания нового контакта.
    const combo = screen.getByRole('combobox');
    fireEvent.click(combo);
    fireEvent.click(screen.getByText(ui.letters.form.createContact));

    // Заполняем ФИО и отправляем форму создания контакта внутри PopoverContent.
    fireEvent.change(screen.getByLabelText(ui.letters.form.contactName), {
      target: { value: 'Петров Пётр' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.letters.form.contactSave }));

    expect(addContactMutate).toHaveBeenCalledWith(
      { fullName: 'Петров Пётр', position: null },
      expect.any(Object),
    );
    expect(parentSubmit).not.toHaveBeenCalled();
  });
});
