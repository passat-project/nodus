// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterAttachment, LetterDetail } from '@nodus/contracts';

import type { WindowSectionControl } from '../../../../shared/workflow/transition-window/window-sections.js';
import { useWindowDraft } from '../../../../shared/workflow/transition-window/use-window-draft.js';
import { DeliveryMailSection } from './delivery-mail-section.js';

vi.mock('../../../../shared/counterparties/queries.js', () => ({
  useCounterpartyCard: () => ({
    data: {
      id: 'cp-1',
      contactPersons: [
        { id: 'c-1', fullName: 'Контакт', email: 'client@example.by', archivedAt: null },
      ],
    },
  }),
}));

vi.mock('../../api/letters-outgoing-mutations.js', () => ({
  useUploadLetterAttachments: () => ({ mutate: vi.fn(), isPending: false }),
}));

function makeCtl(): WindowSectionControl {
  return {
    disabled: false,
    setRegistration: vi.fn(),
    setConfirmActor: vi.fn(),
    setDeliveryMail: vi.fn(),
    setDeliveryOther: vi.fn(),
    setProjectComposition: vi.fn(),
    projectCompositionSelection: null,
    setProjectCompositionSelection: vi.fn(),
    setProjectCompositionMeta: vi.fn(),
  };
}

const ATT_MAIN: LetterAttachment = {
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
};

const ATT_SCAN: LetterAttachment = {
  ...ATT_MAIN,
  id: 'att-scan',
  fileId: 'f-scan',
  name: 'scan.pdf',
  role: 'signed_scan',
};

const ATT_EXTRA: LetterAttachment = {
  ...ATT_MAIN,
  id: 'att-extra',
  fileId: 'f-extra',
  name: 'annex.pdf',
  role: 'attachment',
};

function makeLetter(attachments: LetterAttachment[]): LetterDetail {
  return {
    id: 'l-out',
    direction: 'outgoing',
    regNumber: 'Исх-2026/10',
    regDate: '2026-12-01',
    subject: 'По договору',
    counterparty: { id: 'cp-1', name: 'ООО Заказчик' },
    signer: { id: 'c-1', fullName: 'Контакт', position: null },
    signMethod: 'paper',
    sentToEmails: null,
    mailSendConfigured: true,
    attachments,
  } as unknown as LetterDetail;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('DeliveryMailSection (W2-29)', () => {
  it('позволяет снять чекбокс со скана подписи без цикла повторной установки', () => {
    const ctl = makeCtl();
    const { rerender } = render(
      <DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_SCAN])} ctl={ctl} />,
    );

    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes[1]?.getAttribute('data-state')).toBe('checked');

    // Снимаем галочку со скана подписи.
    fireEvent.click(checkboxes[1]!);
    expect(checkboxes[1]?.getAttribute('data-state')).toBe('unchecked');
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ attachmentIds: ['att-main'] }),
    );

    // Повторный ререндер с тем же сканом не возвращает снятый чекбокс.
    rerender(<DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_SCAN])} ctl={ctl} />);
    expect(screen.getAllByRole('checkbox')[1]?.getAttribute('data-state')).toBe('unchecked');
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ attachmentIds: ['att-main'] }),
    );
  });

  it('автоматически включает новый скан подписи один раз и вычищает удалённые вложения', () => {
    const ctl = makeCtl();
    const { rerender } = render(
      <DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_EXTRA])} ctl={ctl} />,
    );

    // Отмечаем дополнительное вложение.
    fireEvent.click(screen.getAllByRole('checkbox')[1]!);
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(null); // скана ещё нет

    // Появляется новый скан подписи — включается автоматически.
    rerender(
      <DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_EXTRA, ATT_SCAN])} ctl={ctl} />,
    );
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attachmentIds: expect.arrayContaining(['att-scan', 'att-main', 'att-extra']),
      }),
    );

    // Удаляем att-extra с сервера — его id вычищается из выбранных вложений.
    rerender(<DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_SCAN])} ctl={ctl} />);
    expect(ctl.setDeliveryMail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        attachmentIds: ['att-scan', 'att-main'],
      }),
    );
  });

  it('не уходит в бесконечный цикл при рендере с реальным useWindowDraft и свежим объектом ctl', () => {
    let renderCount = 0;
    let latestDeliveryMail: unknown = null;

    function Host() {
      renderCount += 1;
      const state = useWindowDraft(null);
      latestDeliveryMail = state.draft.deliveryMail;
      // Как WindowSection — на каждый рендер передаём свежий объект ctl со стабильными сеттерами.
      const ctl: WindowSectionControl = {
        disabled: false,
        setRegistration: state.setRegistration,
        setConfirmActor: state.setConfirmActor,
        setDeliveryMail: state.setDeliveryMail,
        setDeliveryOther: state.setDeliveryOther,
        setProjectComposition: state.setProjectComposition,
        projectCompositionSelection: state.draft.projectCompositionSelection,
        setProjectCompositionSelection: state.setProjectCompositionSelection,
        setProjectCompositionMeta: state.setProjectCompositionMeta,
      };
      return <DeliveryMailSection letter={makeLetter([ATT_MAIN, ATT_SCAN])} ctl={ctl} />;
    }

    render(<Host />);
    expect(renderCount).toBeLessThan(10);
    expect(latestDeliveryMail).toEqual(
      expect.objectContaining({ attachmentIds: ['att-main', 'att-scan'] }),
    );
  });
});
