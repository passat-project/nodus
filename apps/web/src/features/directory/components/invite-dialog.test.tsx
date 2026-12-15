// @vitest-environment jsdom
/* eslint-disable nodus-internal/max-lines-warn -- Диалог приглашения #815: форма, обязательные атрибуты и серверные ошибки — один связный набор с общими моками и фикстурами; разделение потребовало бы дублировать setup. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ErrorCode, errorMessages, ui } from '@nodus/contracts';

import type { CustomFieldDefinition } from '@nodus/contracts';
import { ApiError } from '../../../shared/api-client.js';
import { InviteDialog } from './invite-dialog.js';

const createInvitation = vi.hoisted(() => ({
  mutateAsync: vi.fn(),
  isPending: false,
}));

const attributeDefinitions = vi.hoisted(() => ({
  data: [] as import('@nodus/contracts').CustomFieldDefinition[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));

vi.mock('../../../shared/custom-fields/queries.js', () => ({
  useCustomFieldDefinitions: () => attributeDefinitions,
}));

vi.mock('../api/directory-api.js', () => ({
  useCreateInvitation: () => createInvitation,
  usePositions: () => ({
    data: [
      {
        id: '00000000-0000-4000-9000-000000000001',
        name: 'Инженер-проектировщик',
        kind: 'management',
      },
    ],
  }),
}));

vi.mock('../../../shared/api/departments-list.js', () => ({
  useDepartmentsList: () => [
    {
      id: '00000000-0000-4000-9000-000000000002',
      name: 'Проектный отдел',
      depth: 0,
      isActive: true,
      headId: null,
      deputyId: null,
    },
    {
      id: '00000000-0000-4000-9000-000000000003',
      name: 'Строительный отдел',
      depth: 0,
      isActive: true,
      headId: null,
      deputyId: null,
    },
  ],
}));

vi.mock('./reference-combobox.js', () => ({
  ReferenceCombobox: ({
    value,
    onChange,
    options,
    ariaLabel,
  }: {
    value: string | null;
    onChange: (id: string | null) => void;
    options: { id: string; label: string }[];
    ariaLabel: string;
  }) => (
    <select
      aria-label={ariaLabel}
      value={value ?? ''}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">—</option>
      {options.map((option) => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const LAST_NAME = '00000000-0000-4000-9000-000000000001';
const DEPARTMENT_A = '00000000-0000-4000-9000-000000000002';
const DEPARTMENT_B = '00000000-0000-4000-9000-000000000003';
const REQUIRED_FIELD_ID = '00000000-0000-4000-9000-000000000011';
const OPTIONAL_FIELD_ID = '00000000-0000-4000-9000-000000000012';

function employeeField(id: string, name: string, requiredOnInvite: boolean): CustomFieldDefinition {
  return {
    id,
    number: 100,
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
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: true,
    },
    requiredOnInvite,
    sortOrder: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };
}

const REQUIRED_FIELD = employeeField(REQUIRED_FIELD_ID, 'Юридическая должность', true);
const OPTIONAL_FIELD = employeeField(OPTIONAL_FIELD_ID, 'Куратор', false);

function fillRequired(overrides: { email?: string } = {}): void {
  fireEvent.change(screen.getByLabelText(/Фамилия/), { target: { value: 'Новиков' } });
  fireEvent.change(screen.getByLabelText(/^Имя/), { target: { value: 'Иван' } });
  fireEvent.change(screen.getByLabelText(/Рабочая почта/), {
    target: { value: overrides.email ?? 'New.Hire@Nodus.by' },
  });
  fireEvent.change(screen.getByLabelText(ui.employees.invitePosition), {
    target: { value: LAST_NAME },
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  attributeDefinitions.data = [];
  attributeDefinitions.isLoading = false;
  attributeDefinitions.isError = false;
});

describe('InviteDialog (#101)', () => {
  it('обязательные поля и предвыбранный отдел уходят в приглашение, затем — ссылка', async () => {
    createInvitation.mutateAsync.mockResolvedValue({
      id: 'user-1',
      token: 't'.repeat(64),
      path: `/invite/${'t'.repeat(64)}`,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      mailDelivery: { status: 'not_configured' },
    });

    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);

    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));

    await waitFor(() => expect(createInvitation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(createInvitation.mutateAsync).toHaveBeenCalledWith({
      email: 'new.hire@nodus.by',
      lastName: 'Новиков',
      firstName: 'Иван',
      middleName: null,
      positionId: LAST_NAME,
      departmentId: DEPARTMENT_A,
      workRate: null,
      hiredAt: null,
    });

    expect(await screen.findByText(ui.employees.inviteLinkTitle)).toBeTruthy();
    const link = screen.getByRole('textbox', { name: ui.employees.inviteLinkLabel });
    expect(link.textContent).toContain('/invite/');
    // Ссылка не обрезается молча: полная — в title строки (после многоточия).
    expect(link.getAttribute('title')).toBe(link.textContent);
  });

  it('«Далее» недоступна, пока не заполнены обязательные поля', () => {
    render(<InviteDialog open onOpenChange={() => undefined} />);
    const next = screen.getByRole('button', {
      name: ui.employees.inviteSubmit,
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    fillRequired();
    fireEvent.change(screen.getByLabelText(ui.employees.inviteDepartment), {
      target: { value: DEPARTMENT_A },
    });
    expect(next.disabled).toBe(false);
  });

  it('обязательный атрибут: без значения «Далее» неактивна, значение уходит', async () => {
    attributeDefinitions.data = [REQUIRED_FIELD];
    createInvitation.mutateAsync.mockResolvedValue({
      id: 'user-1',
      token: 't'.repeat(64),
      path: `/invite/${'t'.repeat(64)}`,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      mailDelivery: { status: 'not_configured' },
    });

    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired();
    const field = await screen.findByLabelText(REQUIRED_FIELD.name);
    const next = screen.getByRole('button', { name: ui.employees.inviteSubmit });
    expect((next as HTMLButtonElement).disabled).toBe(true);

    // Ввод текста сразу активирует «Далее» без ручного blur (иначе клик по disabled-кнопке не снимает фокус).
    fireEvent.change(field, { target: { value: 'Ведущий юрист' } });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: ui.employees.inviteSubmit }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));

    await waitFor(() => expect(createInvitation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(createInvitation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        customFields: { [REQUIRED_FIELD_ID]: 'Ведущий юрист' },
      }),
    );
  });

  it('в приглашении только обязательные кастомные атрибуты', async () => {
    attributeDefinitions.data = [REQUIRED_FIELD, OPTIONAL_FIELD];
    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    await screen.findByLabelText(REQUIRED_FIELD.name);

    expect(screen.getByText(ui.employees.inviteRequiredAttributes)).toBeTruthy();
    expect(screen.queryByLabelText(OPTIONAL_FIELD.name)).toBeNull();
    expect(screen.queryByText('Необязательные атрибуты')).toBeNull();
  });

  it('серверный список незаполненных подсвечивает поля и перечитывает реестр', async () => {
    attributeDefinitions.data = [REQUIRED_FIELD];
    createInvitation.mutateAsync.mockRejectedValue(
      new ApiError(ErrorCode.CUSTOM_FIELD_REQUIRED, 'Required', 422, {
        fields: [{ fieldId: REQUIRED_FIELD_ID, name: REQUIRED_FIELD.name }],
      }),
    );

    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired();
    const field = await screen.findByLabelText(REQUIRED_FIELD.name);
    // Ввод текста сразу активирует «Далее» без ручного blur (иначе клик по disabled-кнопке не снимает фокус).
    fireEvent.change(field, { target: { value: 'Ведущий юрист' } });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: ui.employees.inviteSubmit }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));

    expect(await screen.findByText(ui.customFields.requiredField)).toBeTruthy();
    expect(await screen.findByText(errorMessages[ErrorCode.CUSTOM_FIELD_REQUIRED])).toBeTruthy();
    expect(attributeDefinitions.refetch).toHaveBeenCalled();
  });

  it('ошибка значения атрибута — под полем и снимается при правке', async () => {
    attributeDefinitions.data = [REQUIRED_FIELD];
    createInvitation.mutateAsync.mockRejectedValue(
      new ApiError(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Invalid', 422, {
        issues: [{ fieldId: REQUIRED_FIELD_ID, reason: 'invalid', message: 'bad value' }],
      }),
    );

    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired();
    const field = await screen.findByLabelText(REQUIRED_FIELD.name);
    // Ввод текста сразу активирует «Далее» без ручного blur (иначе клик по disabled-кнопке не снимает фокус).
    fireEvent.change(field, { target: { value: 'Ведущий юрист' } });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: ui.employees.inviteSubmit }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));

    expect(await screen.findByText(ui.customFields.issues.invalid)).toBeTruthy();
    expect(
      await screen.findByText(errorMessages[ErrorCode.CUSTOM_FIELD_VALUE_INVALID]),
    ).toBeTruthy();

    fireEvent.change(field, { target: { value: 'Главный юрист' } });
    fireEvent.blur(field);
    await waitFor(() => expect(screen.queryByText(ui.customFields.issues.invalid)).toBeNull());
    expect(screen.queryByText(errorMessages[ErrorCode.CUSTOM_FIELD_VALUE_INVALID])).toBeNull();
  });

  it('без звёздочек и клиентских «Укажите фамилию»: сигнал — неактивная «Далее»', () => {
    render(<InviteDialog open onOpenChange={() => undefined} />);
    expect(screen.queryByText('*', { exact: false })).toBeNull();
    fireEvent.blur(screen.getByLabelText(/Фамилия/));
    expect(screen.queryByText(/Укажите фамилию/)).toBeNull();
    expect(screen.getByLabelText(/Фамилия/).getAttribute('aria-invalid')).toBeNull();
  });

  it('необязательные ставка и дата приёма уходят в приглашение', async () => {
    createInvitation.mutateAsync.mockResolvedValue({
      id: 'user-1',
      token: 't'.repeat(64),
      path: `/invite/${'t'.repeat(64)}`,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      mailDelivery: { status: 'not_configured' },
    });
    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired();
    fireEvent.change(screen.getByLabelText(ui.employees.fieldWorkRate), {
      target: { value: '0.5' },
    });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));

    await waitFor(() => expect(createInvitation.mutateAsync).toHaveBeenCalledTimes(1));
    expect(createInvitation.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ workRate: 0.5, hiredAt: null }),
    );
  });

  it('некорректная почта — ошибка сервера под полем, без тоста', async () => {
    createInvitation.mutateAsync.mockRejectedValue(
      new ApiError(ErrorCode.VALIDATION_FAILED, 'Invalid payload', 400, {
        issues: [{ path: 'email', code: 'invalid_format', message: 'Invalid email' }],
      }),
    );
    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired({ email: 'not-an-email' });
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));
    expect(await screen.findByText('Проверьте правильность заполнения полей')).toBeTruthy();
    expect(screen.getByLabelText(/Рабочая почта/).getAttribute('aria-invalid')).toBe('true');
  });

  it('дубль почты с сервера — inline под «Рабочей почтой», без тоста', async () => {
    createInvitation.mutateAsync.mockRejectedValue(
      new ApiError(ErrorCode.DIRECTORY_EMAIL_TAKEN, 'Email already exists', 409),
    );
    render(<InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />);
    fillRequired();
    fireEvent.click(screen.getByRole('button', { name: ui.employees.inviteSubmit }));
    await waitFor(() =>
      expect(screen.getByText('Пользователь с таким email уже существует')).toBeTruthy(),
    );
    const email = screen.getByLabelText(/Рабочая почта/);
    expect(email.getAttribute('aria-invalid')).toBe('true');
  });

  it('повторное открытие из другого подразделения подставляет его отдел', () => {
    const { rerender } = render(
      <InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_A} />,
    );
    const department = () =>
      screen.getByLabelText(ui.employees.inviteDepartment) as HTMLSelectElement;
    expect(department().value).toBe(DEPARTMENT_A);

    rerender(
      <InviteDialog
        open={false}
        onOpenChange={() => undefined}
        initialDepartmentId={DEPARTMENT_A}
      />,
    );
    rerender(
      <InviteDialog open onOpenChange={() => undefined} initialDepartmentId={DEPARTMENT_B} />,
    );
    expect(department().value).toBe(DEPARTMENT_B);
  });
});
