// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DictionaryItem, LetterDetail, LetterRegistrationField } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { registrationReasonText } from '../../lib/registration-draft.js';
import { RegistrationSection } from './registration-section.js';

const h = vi.hoisted(() => ({
  methods: [] as DictionaryItem[],
  projects: [] as Array<{ id: string; visibility: 'open' | 'secret' }>,
  lastInvalidKeys: {} as Partial<Record<LetterRegistrationField, string>>,
}));

vi.mock('../../../../shared/api/projects-available.js', () => ({
  projectsAvailable: () => true,
}));

vi.mock('../../../../shared/api/projects-list.js', () => ({
  useProjectsList: () => ({ data: { items: h.projects } }),
}));

vi.mock('../../api/letters-queries.js', () => ({
  useReceiptMethods: () => ({ data: h.methods }),
}));

vi.mock('../../api/letters-mutations.js', () => ({
  useSetMainDocument: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock('./registration-fields.js', () => ({
  RegistrationFields: ({
    invalidKeys = {},
  }: {
    invalidKeys?: Partial<Record<LetterRegistrationField, string>>;
  }) => {
    h.lastInvalidKeys = invalidKeys;
    return (
      <div data-testid="reg-fields">
        {Object.entries(invalidKeys).map(([field, text]) => (
          <span key={field} data-testid={`err-${field}`}>
            {text}
          </span>
        ))}
      </div>
    );
  },
}));

vi.mock('./registration-summary.js', () => ({
  RegistrationSummary: () => <div data-testid="reg-summary" />,
}));

const EMAIL_METHOD: DictionaryItem = {
  id: '90000000-0000-4000-8000-000000000001',
  dictionaryId: '90000000-0000-4000-8000-000000000000',
  parentId: null,
  code: 'email',
  name: 'Электронная почта',
  color: null,
  isActive: true,
  sortOrder: 0,
};

/** Создаёт тестовый контроллер секции окна перехода. */
function makeCtl(): WindowSectionControl {
  return {
    disabled: false,
    setRegistration: vi.fn(),
    setDeliveryMail: vi.fn(),
    setDeliveryOther: vi.fn(),
    setConfirmActor: vi.fn(),
    setProjectComposition: vi.fn(),
    projectCompositionSelection: null,
    setProjectCompositionSelection: vi.fn(),
    setProjectCompositionMeta: vi.fn(),
  };
}

/** Создаёт базовую карточку незарегистрированного входящего письма. */
function makeLetter(overrides: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: '70000000-0000-4000-8000-000000000010',
    typeId: '20000000-0000-4000-8000-000000000010',
    direction: 'incoming',
    stage: { id: 's-1', name: 'Новое', order: 0, systemState: 'backlog', color: 'neutral' },
    regNumber: null,
    regDate: null,
    registeredAt: null,
    receivedAt: '2026-10-20T08:00:00.000Z',
    source: 'mail',
    mailFromName: 'Иванов',
    mailFromAddress: 'ivanov@example.by',
    subject: 'Запрос по объекту',
    counterparty: { id: 'd0000000-0000-4000-8000-000000000001', name: 'ООО Заказчик' },
    signer: null,
    theirNumber: '15/А',
    theirDate: '2026-10-19',
    receiptMethod: null,
    project: null,
    addressee: {
      id: 'u0000000-0000-4000-8000-000000000001',
      displayName: 'Директор',
      avatarUrl: null,
    },
    executor: null,
    resolver: null,
    responseDeadline: null,
    replyTo: null,
    replySuggestion: null,
    counterpartySuggestion: null,
    attachmentCount: 1,
    attachments: [
      {
        id: 'att-1',
        fileId: 'f-1',
        name: 'scan.pdf',
        mime: 'application/pdf',
        size: 1024,
        role: 'attachment',
        inline: false,
        contentId: null,
        url: '/files/f-1',
        pdfUrl: null,
        previewKind: 'pdf',
      },
    ],
    body: { kind: 'none' },
    customFields: {},
    customFieldRefs: [],
    attachedRefs: [],
    canManageRelations: false,
    access: { canEdit: true, canDeleteSpam: false, canJoin: false, isParticipant: false },
    resolution: null,
    resolvedAt: null,
    observers: [],
    readers: [],
    awaiting: [],
    press: null,
    projectLocked: false,
    viewed: true,
    confidential: false,
    ...overrides,
  } as unknown as LetterDetail;
}

afterEach(() => {
  cleanup();
  h.methods = [];
  h.projects = [];
  h.lastInvalidKeys = {};
});

describe('RegistrationSection (W2-27)', () => {
  it('синхронизирует setRegistration на монтировании, после догрузки справочника и выбора основного документа', () => {
    const ctl = makeCtl();
    const letter = makeLetter();

    // 1. Монтирование без справочника способов поступления — ввод ещё неполный (null).
    const { rerender } = render(
      <RegistrationSection letter={letter} ctl={ctl} serverIssue={null} />,
    );
    expect(ctl.setRegistration).toHaveBeenLastCalledWith(null);

    // 2. Справочник способов поступления догрузился — умолчание подставлено, ввод синхронизирован.
    h.methods = [EMAIL_METHOD];
    rerender(<RegistrationSection letter={letter} ctl={ctl} serverIssue={null} />);
    expect(ctl.setRegistration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        counterpartyId: 'd0000000-0000-4000-8000-000000000001',
        receiptMethodId: EMAIL_METHOD.id,
        theirNumber: '15/А',
      }),
    );

    // 3. Пользователь выбрал основной документ звёздочкой — ввод снова синхронизируется.
    const callsBeforeStar = vi.mocked(ctl.setRegistration).mock.calls.length;
    rerender(
      <RegistrationSection
        letter={makeLetter({ body: { kind: 'document', attachmentId: 'att-1' } })}
        ctl={ctl}
        serverIssue={null}
      />,
    );
    expect(vi.mocked(ctl.setRegistration).mock.calls.length).toBeGreaterThan(callsBeforeStar);
  });

  it('подсвечивает missingFields при 422 WORKFLOW_TRANSITION_FORM_INVALID (attempted=true)', () => {
    const ctl = makeCtl();
    const incomplete = makeLetter({ theirNumber: null, addressee: null, subject: '' });
    render(<RegistrationSection letter={incomplete} ctl={ctl} serverIssue={null} attempted />);

    expect(screen.getByTestId('err-theirNumber').textContent).toBe(registrationReasonText.required);
    expect(screen.getByTestId('err-addresseeId').textContent).toBe(registrationReasonText.required);
    expect(screen.getByTestId('err-subject').textContent).toBe(registrationReasonText.required);
  });

  it('отображает serverIssue в invalidKeys и в MainDocumentSection без проглатывания', () => {
    const ctl = makeCtl();
    const { rerender } = render(
      <RegistrationSection
        letter={makeLetter()}
        ctl={ctl}
        serverIssue={{ field: 'counterpartyId', reason: 'inactive' }}
      />,
    );
    expect(screen.getByTestId('err-counterpartyId').textContent).toBe(
      registrationReasonText.inactive,
    );

    // Ошибка по основному документу отображается в MainDocumentSection.
    rerender(
      <RegistrationSection
        letter={makeLetter({ body: { kind: 'document', attachmentId: 'att-1' } })}
        ctl={ctl}
        serverIssue={{ field: 'mainDocument', reason: 'required' }}
      />,
    );
    expect(screen.getByText(registrationReasonText.required, { selector: 'p' })).toBeTruthy();

    // Неизвестное поле выводится fallback-ошибкой под формой.
    rerender(
      <RegistrationSection
        letter={makeLetter()}
        ctl={ctl}
        serverIssue={{ field: 'unknownField', reason: 'unknownReason' }}
      />,
    );
    expect(screen.getByText(ui.letters.form.invalid)).toBeTruthy();
  });

  it('синхронизирует confidential=true в setRegistration для письма закрытого проекта (#2038)', () => {
    const ctl = makeCtl();
    h.methods = [EMAIL_METHOD];
    const secretProjectId = '50000000-0000-4000-8000-000000000099';
    h.projects = [{ id: secretProjectId, visibility: 'secret' }];
    const letter = makeLetter({
      confidential: false,
      project: { id: secretProjectId, code: 'SEC', name: 'Закрытый', visibility: 'open' } as never,
    });
    render(<RegistrationSection letter={letter} ctl={ctl} serverIssue={null} />);
    expect(ctl.setRegistration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        projectId: secretProjectId,
        confidential: true,
      }),
    );
  });
});
