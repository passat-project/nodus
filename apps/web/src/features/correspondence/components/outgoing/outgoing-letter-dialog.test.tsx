// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { lettersKeys } from '../../../../shared/api/letters-keys.js';
import { OutgoingLetterDialog } from './outgoing-letter-dialog.js';

if (typeof globalThis.ResizeObserver === 'undefined') {
  /** Заглушка ResizeObserver для jsdom (используется Radix Switch/Dialog). */
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const TYPE_1 = '20000000-0000-4000-8000-000000000001';
const TYPE_2 = '20000000-0000-4000-8000-000000000002';

const DEFAULT_TYPES = [
  {
    id: TYPE_1,
    code: 'letter-outgoing',
    name: 'Исходящее письмо',
    direction: 'outgoing',
    creationForm: null,
    viewer: { canCreate: true },
  },
] as Record<string, unknown>[];

const h = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  apiUpload: vi.fn(),
  toastError: vi.fn(),
  letterTypes: [] as Record<string, unknown>[],
  definitions: [] as Record<string, unknown>[],
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: (...args: unknown[]) => h.toastError(...args) },
}));

vi.mock('../../../../shared/api-client.js', () => ({
  ApiError: class extends Error {},
  apiUpload: (...args: unknown[]) => h.apiUpload(...args),
}));

vi.mock('../../api/letters-outgoing-mutations.js', () => ({
  useCreateOutgoingLetter: () => ({ mutateAsync: h.mutateAsync, isPending: false }),
}));

vi.mock('../../api/letters-queries.js', () => ({
  useLetterTypes: () => ({ data: h.letterTypes.length > 0 ? h.letterTypes : DEFAULT_TYPES }),
}));

vi.mock('../../../../shared/api/letters-list.js', () => ({
  useLettersInfinite: () => ({ data: undefined }),
  letterRows: () => [],
}));

vi.mock('../../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => ({ data: h.definitions }),
}));

vi.mock('../../../../shared/custom-fields/value-editor.js', () => ({
  CustomFieldEditor: ({
    definition,
    value,
    onCommit,
  }: {
    definition: { id: string };
    value: unknown;
    onCommit: (next: string) => void;
  }) => (
    <input
      data-testid={`cf-${definition.id}`}
      value={typeof value === 'string' ? value : ''}
      onChange={(e) => onCommit(e.target.value)}
    />
  ),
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

vi.mock('@nodus/ui/components/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string;
    onValueChange: (next: string) => void;
    children: React.ReactNode;
  }) => (
    <div>
      <select
        data-testid="type-select"
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
      >
        <option value={TYPE_1}>Исходящее письмо</option>
        <option value={TYPE_2}>Исходящее второе</option>
      </select>
      {children}
    </div>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: () => null,
  SelectItem: () => null,
}));

function renderDialog(props: Parameters<typeof OutgoingLetterDialog>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <OutgoingLetterDialog {...props} />
      </QueryClientProvider>,
    ),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.letterTypes = [];
  h.definitions = [];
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

const makeCreatedDetail = (id: string, patch: Partial<LetterDetail> = {}): LetterDetail =>
  ({
    id,
    typeId: 't-out',
    direction: 'outgoing',
    stage: { id: 's-1', name: 'Черновик', order: 0, systemState: 'backlog', color: 'neutral' },
    regNumber: null,
    regDate: null,
    registeredAt: null,
    receivedAt: '2026-12-01T10:00:00.000Z',
    source: 'manual',
    subject: 'Тест',
    attachmentCount: 0,
    attachments: [],
    viewed: true,
    confidential: false,
    ...patch,
  }) as unknown as LetterDetail;

describe('OutgoingLetterDialog (#464, W2-30)', () => {
  it('в режиме «Ответить» предзаполняет тему, корреспондента, проект и блокирует снятие конфиденциальности', async () => {
    const created = makeCreatedDetail('out-1');
    h.mutateAsync.mockResolvedValue(created);
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();

    renderDialog({ open: true, onOpenChange, replyTo: incomingLetter, onCreated });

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
      expect(h.mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          typeId: TYPE_1,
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

  it('W2-30: при сбое загрузки файлов не создаёт второй черновик, тостит ошибку, а при повторе догружает и обновляет кэш', async () => {
    const draft = makeCreatedDetail('out-retry', { attachmentCount: 0 });
    const withFiles = makeCreatedDetail('out-retry', { attachmentCount: 1 });
    h.mutateAsync.mockResolvedValueOnce(draft);
    h.apiUpload.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(withFiles);
    const onCreated = vi.fn();
    const onOpenChange = vi.fn();

    const { client } = renderDialog({
      open: true,
      onOpenChange,
      replyTo: incomingLetter,
      onCreated,
    });

    const fileInput = document.body.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [new File(['%PDF'], 'doc.pdf', { type: 'application/pdf' })] },
    });

    const submitBtn = screen.getByRole('button', { name: ui.common.create });
    fireEvent.click(submitBtn);

    await waitFor(() => expect(h.toastError).toHaveBeenCalledTimes(1));
    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(onCreated).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    // Повторный клик догружает файл в уже созданный черновик без повторного POST /letters/outgoing.
    fireEvent.click(submitBtn);

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(withFiles));
    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(
      client.getQueryData<LetterDetail>(lettersKeys.detail('out-retry'))?.attachmentCount,
    ).toBe(1);
  });

  it('W2-30: блокирует double-submit и закрытие по Escape во время отправки; сбрасывает customFields при смене typeId', async () => {
    const cfId = '58000000-0000-4000-8000-000000000099';
    h.letterTypes = [
      {
        id: TYPE_1,
        code: 'letter-outgoing',
        name: 'Исходящее письмо',
        direction: 'outgoing',
        creationForm: {
          fields: [{ key: `cf.${cfId}`, label: null, required: false, preset: null }],
          chips: [],
        },
        viewer: { canCreate: true },
      },
      {
        id: TYPE_2,
        code: 'letter-outgoing-2',
        name: 'Исходящее второе',
        direction: 'outgoing',
        creationForm: { fields: [], chips: [] },
        viewer: { canCreate: true },
      },
    ];
    h.definitions = [
      {
        id: cfId,
        type: 'text',
        name: 'Доп поле',
        bindings: {
          processTypeIds: [TYPE_1],
          projectTypeIds: [],
          nodeKindIds: [],
          registryIds: [],
          resourceTypeIds: [],
          employeeCard: false,
        },
      },
    ];

    let resolveCreate!: (v: LetterDetail) => void;
    h.mutateAsync.mockImplementationOnce(
      () =>
        new Promise<LetterDetail>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    const onOpenChange = vi.fn();
    renderDialog({ open: true, onOpenChange, replyTo: incomingLetter, onCreated: vi.fn() });

    // Вводим кастомное поле и меняем тип письма — customFields сбрасывается.
    fireEvent.change(screen.getByTestId(`cf-${cfId}`), { target: { value: 'секрет' } });
    fireEvent.change(screen.getByTestId('type-select'), { target: { value: TYPE_2 } });

    const submitBtn = screen.getByRole('button', { name: ui.common.create });
    // Два синхронных клика подряд — защита submittingRef пропустит только один запрос.
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    expect(h.mutateAsync).toHaveBeenCalledTimes(1);
    expect(h.mutateAsync).toHaveBeenCalledWith(
      expect.not.objectContaining({ customFields: expect.anything() }),
    );

    // Во время отправки Escape не закрывает диалог.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    resolveCreate(makeCreatedDetail('out-3'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });
});
