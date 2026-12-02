// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { ConfirmActorSection } from './confirm-actor-section.js';
import { DeliveryMailSection } from './delivery-mail-section.js';
import { DeliveryOtherSection } from './delivery-other-section.js';
import { EmailChipsField } from './email-chips-field.js';
import { OutgoingReplyToField } from './outgoing-reply-to-field.js';

vi.mock('../../../../shared/api/letters-list.js', () => ({
  useLettersInfinite: () => ({
    data: {
      pages: [
        {
          items: [
            {
              id: 'l-in-1',
              regNumber: 'Вх-2026/9',
              regDate: '2026-12-01',
              subject: 'Запрос по договору',
              counterparty: { id: 'cp-1', name: 'ООО Заказчик', archivedAt: null },
              confidential: false,
            },
          ],
        },
      ],
    },
  }),
  letterRows: (data: { pages?: { items: unknown[] }[] } | undefined) =>
    data?.pages?.flatMap((p) => p.items) ?? [],
}));

vi.mock('../../../../shared/api/users-list.js', () => ({
  useUsersSearch: () => ({
    data: {
      items: [{ id: 'u-extra', displayName: 'Дополнительный Подписант', avatarUrl: null }],
    },
  }),
}));

vi.mock('../../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({
    data: {
      id: 'cp-1',
      contactPersons: [
        { id: 'contact-1', fullName: 'Иван Заказчик', email: 'zakaz@example.by', archivedAt: null },
        {
          id: 'contact-2',
          fullName: 'Архивный',
          email: 'old@example.by',
          archivedAt: '2026-01-01',
        },
      ],
    },
  }),
}));

vi.mock('../../api/letters-queries.js', () => ({
  useDeliveryMethods: () => ({
    data: [
      { id: 'm-courier', name: 'Нарочным' },
      { id: 'm-post', name: 'Заказным с уведомлением' },
    ],
  }),
}));

const uploadMutate = vi.fn();
vi.mock('../../api/letters-outgoing-mutations.js', () => ({
  useUploadLetterAttachments: () => ({ mutate: uploadMutate, isPending: false }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Минимальный контроллер секции окна перехода для unit-тестов. */
function makeCtl(): WindowSectionControl {
  return {
    disabled: false,
    setRegistration: vi.fn(),
    setConfirmActor: vi.fn(),
    setDeliveryMail: vi.fn(),
    setDeliveryOther: vi.fn(),
  };
}

/** Минимальная карточка исходящего письма для тестов секций подписи и отправки. */
function makeLetter(overrides: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: 'l-1',
    direction: 'outgoing',
    typeId: 't-out',
    typeName: 'Исходящее письмо',
    workflowId: 'wf-out',
    stage: { id: 's-1', name: 'Готово к отправке', color: '#22c55e', systemState: 'active' },
    stageOutcome: null,
    regNumber: 'Исх-2026/10',
    regDate: '2026-12-01',
    registeredAt: '2026-12-01T10:00:00.000Z',
    registrar: null,
    receivedAt: '2026-12-01T09:00:00.000Z',
    source: 'manual',
    subject: 'По договору № 10',
    counterparty: { id: 'cp-1', name: 'ООО Заказчик', archivedAt: null },
    signer: { id: 'contact-1', fullName: 'Иван Заказчик', archivedAt: null },
    theirNumber: null,
    theirDate: null,
    receiptMethod: null,
    project: null,
    addressee: null,
    executor: null,
    resolver: null,
    resolution: null,
    responseDeadline: null,
    confidential: false,
    fromEmail: null,
    signedBy: { id: 'u-dir', displayName: 'Директор', avatarUrl: null },
    signedAt: '2026-12-01T09:30:00.000Z',
    signMethod: 'paper',
    sentAt: null,
    sendMethod: null,
    sentToEmails: null,
    sendNote: null,
    sendError: null,
    closedReason: null,
    defaultSigners: [
      { id: 'u-dir', displayName: 'Директор Главный', avatarUrl: null },
      { id: 'u-gip', displayName: 'Зам Директора', avatarUrl: null },
    ],
    mailSendConfigured: true,
    createdBy: { id: 'u-author', displayName: 'Автор', avatarUrl: null },
    attachments: [
      {
        id: 'att-main',
        fileId: 'f-main',
        name: 'letter.pdf',
        mime: 'application/pdf',
        size: 1024,
        role: 'main',
        inline: false,
      },
      {
        id: 'att-scan',
        fileId: 'f-scan',
        name: 'scan.pdf',
        mime: 'application/pdf',
        size: 2048,
        role: 'signed_scan',
        inline: false,
      },
    ],
    bodyHtml: null,
    bodyText: null,
    replyTo: null,
    replies: [],
    relations: [],
    attachedRefs: [],
    participants: [],
    customFields: {},
    customFieldRefs: [],
    press: null,
    access: {
      canEdit: false,
      canEditFiles: false,
      canUploadSignedScan: true,
      canManageParticipants: false,
      canManageRelations: false,
      canDelete: false,
    },
    ...overrides,
  } as unknown as LetterDetail;
}

describe('Секции окон исходящего письма (#464)', () => {
  it('ConfirmActorSection (режим подписанта): выбирает «На бумаге», ЭЦП заблокирована', () => {
    const ctl = makeCtl();
    render(<ConfirmActorSection letter={makeLetter()} ctl={ctl} pickActor={false} />);

    expect(ctl.setConfirmActor).toHaveBeenCalledWith({ method: 'paper' });
    const esignBtn = screen.getByRole('radio', {
      name: new RegExp(ui.letters.outgoing.signedByEsign),
    });
    expect((esignBtn as HTMLButtonElement).disabled).toBe(true);
  });

  it('ConfirmActorSection (режим канцелярии): выбирает подписавшего из списка компании', () => {
    const ctl = makeCtl();
    render(<ConfirmActorSection letter={makeLetter()} ctl={ctl} pickActor />);

    expect(ctl.setConfirmActor).toHaveBeenCalledWith({ method: 'paper', actorUserId: 'u-dir' });
    fireEvent.click(screen.getByRole('option', { name: /Зам Директора/ }));
    expect(ctl.setConfirmActor).toHaveBeenLastCalledWith({ method: 'paper', actorUserId: 'u-gip' });
  });

  it('DeliveryMailSection: предзаполняет контакт корреспондента и проверяет скан бумажной подписи', () => {
    const ctl = makeCtl();
    const letterWithoutScan = makeLetter({
      attachments: [
        {
          id: 'att-main',
          fileId: 'f-main',
          name: 'letter.pdf',
          mime: 'application/pdf',
          size: 1024,
          role: 'main',
          inline: false,
          contentId: null,
          url: '/files/f-main',
          pdfUrl: null,
          previewKind: 'pdf',
        },
      ],
    });
    const { rerender } = render(<DeliveryMailSection letter={letterWithoutScan} ctl={ctl} />);

    // Без скана бумажной подписи отправка блокируется (null).
    expect(screen.getByText(ui.letters.outgoing.signedScanRequired)).toBeTruthy();
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(null);

    // Со сканом — форма валидна, подставлен email подписанта контрагента и вложения.
    rerender(<DeliveryMailSection letter={makeLetter()} ctl={ctl} />);
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: ['zakaz@example.by'],
        attachmentIds: expect.arrayContaining(['att-scan', 'att-main']),
      }),
    );
  });

  it('DeliveryOtherSection: без способа отправки форма невалидна, после примечания — обновляется', () => {
    const ctl = makeCtl();
    render(<DeliveryOtherSection ctl={ctl} />);

    expect(ctl.setDeliveryOther).toHaveBeenCalledWith(null);
    const noteInput = screen.getByPlaceholderText(ui.letters.outgoing.sendNotePlaceholder);
    fireEvent.change(noteInput, { target: { value: 'Передано курьеру' } });
    expect(ctl.setDeliveryOther).toHaveBeenLastCalledWith(null);
  });

  it('ConfirmActorSection: фильтрует список подписантов по строке поиска', () => {
    const ctl = makeCtl();
    render(<ConfirmActorSection letter={makeLetter()} ctl={ctl} pickActor />);

    const searchInput = screen.getByPlaceholderText(ui.letters.outgoing.signPersonPlaceholder);
    fireEvent.change(searchInput, { target: { value: 'Зам' } });
    expect(screen.queryByRole('option', { name: /Директор Главный/ })).toBeNull();
    expect(screen.getByRole('option', { name: /Зам Директора/ })).toBeTruthy();
  });

  it('EmailChipsField: добавляет валидный email, переключает quickContacts и удаляет чип', () => {
    const onChange = vi.fn();
    render(
      <EmailChipsField
        label="Кому"
        required
        emails={['first@example.by']}
        quickContacts={[{ email: 'quick@example.by', label: 'Контакт' }]}
        disabled={false}
        onChange={onChange}
      />,
    );

    const input = screen.getByPlaceholderText(
      ui.letters.outgoing.sendMailAddEmail,
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'bad-email' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'second@example.by' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith(['first@example.by', 'second@example.by']);

    fireEvent.click(screen.getByText(/Контакт/));
    expect(onChange).toHaveBeenCalledWith(['first@example.by', 'quick@example.by']);

    fireEvent.click(
      screen.getByRole('button', {
        name: `${ui.letters.outgoing.removeAttachment}: first@example.by`,
      }),
    );
    expect(onChange).toHaveBeenCalledWith([]);
  });

  it('OutgoingReplyToField: выбирает письмо из поиска и очищает выбор', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <OutgoingReplyToField value={null} locked={false} disabled={false} onChange={onChange} />,
    );

    const searchInput = screen.getByPlaceholderText(ui.letters.relations.targetPlaceholder);
    fireEvent.focus(searchInput);
    fireEvent.click(screen.getByText('Вх-2026/9'));
    expect(onChange).toHaveBeenCalledWith({
      id: 'l-in-1',
      regNumber: 'Вх-2026/9',
      subject: 'Запрос по договору',
      confidential: false,
    });

    rerender(
      <OutgoingReplyToField
        value={{
          id: 'l-in-1',
          regNumber: 'Вх-2026/9',
          subject: 'Запрос по договору',
          confidential: false,
        }}
        locked={false}
        disabled={false}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: ui.common.close }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
