// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { OutgoingLetterDialog } from './outgoing-letter-dialog.js';

if (typeof globalThis.ResizeObserver === 'undefined') {
  /** Заглушка ResizeObserver для jsdom (используется Radix Switch/Dialog). */
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const mutateAsync = vi.fn();

vi.mock('../../api/letters-outgoing-mutations.js', () => ({
  useCreateOutgoingLetter: () => ({ mutateAsync, isPending: false }),
}));

vi.mock('../../api/letters-queries.js', () => ({
  useLetterTypes: () => ({
    data: [
      {
        id: 't-out',
        code: 'letter-outgoing',
        name: 'Исходящее письмо',
        direction: 'outgoing',
        creationForm: null,
        viewer: { canCreate: true },
      },
    ],
  }),
}));

vi.mock('../../../../shared/api/letters-list.js', () => ({
  useLettersInfinite: () => ({ data: undefined }),
  letterRows: () => [],
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: [] }),
}));

vi.mock('../../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => false,
}));

vi.mock('../../../../shared/counterparties/counterparty-combobox.js', () => ({
  CounterpartyCombobox: ({
    value,
    onChange,
  }: {
    value: { id: string; name: string } | null;
    onChange: (next: { id: string; name: string; archivedAt: null } | null) => void;
  }) => (
    <button
      type="button"
      data-testid="counterparty"
      onClick={() => onChange({ id: 'cp-2', name: 'РУП Главгосстройэкспертиза', archivedAt: null })}
    >
      {value?.name ?? '—'}
    </button>
  ),
}));

vi.mock('../registration/signer-field.js', () => ({
  SignerField: ({ value }: { value: { fullName: string } | null }) => (
    <div data-testid="signer">{value?.fullName ?? '—'}</div>
  ),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Минимальное входящее письмо для проверки режима «Ответить». */
const incomingLetter = {
  id: 'in-1',
  direction: 'incoming',
  regNumber: 'Вх-2026/12',
  regDate: '2026-12-01',
  theirNumber: '44/Б',
  theirDate: '2026-11-30',
  subject: 'Запрос документации',
  counterparty: { id: 'cp-1', name: 'ООО Заказчик', archivedAt: null },
  signer: { id: 'ct-1', fullName: 'Иван Петров', archivedAt: null },
  project: { id: 'pr-1', code: 'П-01', name: 'Школа' },
  confidential: true,
} as unknown as LetterDetail;

describe('OutgoingLetterDialog (#464)', () => {
  it('в режиме «Ответить» предзаполняет тему, корреспондента, проект и блокирует снятие конфиденциальности', async () => {
    const created = { id: 'out-1' } as LetterDetail;
    mutateAsync.mockResolvedValue(created);
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <OutgoingLetterDialog
        open
        onOpenChange={onOpenChange}
        replyTo={incomingLetter}
        onCreated={onCreated}
      />,
    );

    expect(screen.getByText(ui.letters.outgoing.replyTitle)).toBeTruthy();
    const subjectInput = screen.getByPlaceholderText(
      ui.letters.outgoing.subjectPlaceholder,
    ) as HTMLInputElement;
    expect(subjectInput.value).toContain('На № 44/Б');
    expect(screen.getByTestId('counterparty').textContent).toBe('ООО Заказчик');

    const confSwitch = screen.getByRole('switch') as HTMLButtonElement;
    expect(confSwitch.disabled).toBe(true);
    expect(confSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: ui.common.create }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          typeId: 't-out',
          replyToLetterId: 'in-1',
          counterpartyId: 'cp-1',
          signerId: 'ct-1',
          projectId: 'pr-1',
          confidential: true,
        }),
      );
      expect(onCreated).toHaveBeenCalledWith(created);
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  it('без входящего создаёт пустой черновик после ввода темы', async () => {
    const created = { id: 'out-2' } as LetterDetail;
    mutateAsync.mockResolvedValue(created);
    const onCreated = vi.fn();

    render(<OutgoingLetterDialog open onOpenChange={vi.fn()} onCreated={onCreated} />);

    const submit = screen.getByRole('button', { name: ui.common.create }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    fireEvent.change(screen.getByPlaceholderText(ui.letters.outgoing.subjectPlaceholder), {
      target: { value: 'Письмо в экспертизу' },
    });
    // Контрагент обязателен в дефолтной форме создания письма — выбираем его.
    expect(submit.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('counterparty'));
    expect(submit.disabled).toBe(false);

    fireEvent.click(submit);
    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: 'Письмо в экспертизу',
          counterpartyId: 'cp-2',
          confidential: false,
        }),
      );
    });
  });
});
