// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LetterDetail, PressRoundView, WorkflowTransition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { LetterPressButton } from './letter-action-modals.js';
import { LetterFilesBlock } from './letter-files-block.js';

const uploadMutate = vi.fn();
const removeMutate = vi.fn();
const setMainMutate = vi.fn();

vi.mock('../../api/letters-mutations.js', () => ({
  useSetMainDocument: () => ({ mutate: setMainMutate, isPending: false }),
}));

vi.mock('../../api/letters-outgoing-mutations.js', () => ({
  useUploadLetterAttachments: () => ({ mutate: uploadMutate, isPending: false }),
  useDeleteLetterAttachment: () => ({ mutate: removeMutate, isPending: false }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Минимальная карточка исходящего с файлами для проверки блока вложений. */
function makeLetter(overrides: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: 'l-out',
    direction: 'outgoing',
    registeredAt: null,
    body: { kind: 'document', attachmentId: 'att-main' },
    attachments: [
      {
        id: 'att-main',
        fileId: 'f-main',
        role: 'main',
        name: 'draft.docx',
        mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        size: 2048,
        contentId: null,
        inline: false,
        url: '/files/f-main',
        pdfUrl: '/files/f-main/pdf',
        previewKind: 'office',
      },
      {
        id: 'att-extra',
        fileId: 'f-extra',
        role: 'attachment',
        name: 'annex.pdf',
        mime: 'application/pdf',
        size: 1024,
        contentId: null,
        inline: false,
        url: '/files/f-extra',
        pdfUrl: null,
        previewKind: 'pdf',
      },
    ],
    access: {
      canEdit: true,
      canDeleteSpam: false,
      canJoin: false,
      isParticipant: true,
      canEditFiles: true,
      canUploadSignedScan: false,
      canReply: false,
    },
    ...overrides,
  } as unknown as LetterDetail;
}

describe('LetterFilesBlock (#464)', () => {
  it('в черновике исходящего показывает замену документа, добавление и удаление приложений', () => {
    const onOpen = vi.fn();
    const { container } = render(
      <LetterFilesBlock letter={makeLetter()} activeId={null} onOpen={onOpen} />,
    );

    expect(screen.getByText(ui.letters.outgoing.replaceDocument)).toBeTruthy();
    expect(screen.getByText(ui.letters.outgoing.addAttachment)).toBeTruthy();

    const inputs = container.querySelectorAll('input[type="file"]');
    const file = new File(['abc'], 'new.pdf', { type: 'application/pdf' });
    fireEvent.change(inputs[0]!, { target: { files: [file] } });
    expect(uploadMutate).toHaveBeenCalledWith({ role: 'main', files: [file] });

    fireEvent.change(inputs[1]!, { target: { files: [file] } });
    expect(uploadMutate).toHaveBeenCalledWith({ role: 'attachment', files: [file] });

    const delButtons = screen.getAllByRole('button', {
      name: new RegExp(ui.letters.outgoing.removeAttachment),
    });
    fireEvent.click(delButtons[0]!);
    expect(removeMutate).toHaveBeenCalledWith('att-main');
  });

  it('после регистрации бумажной подписи показывает канцелярии загрузку скана', () => {
    const { container } = render(
      <LetterFilesBlock
        letter={makeLetter({
          registeredAt: '2026-12-01T10:00:00.000Z',
          access: {
            canEdit: false,
            canDeleteSpam: false,
            canJoin: false,
            isParticipant: false,
            canEditFiles: false,
            canUploadSignedScan: true,
            canReply: false,
          },
        })}
        activeId={null}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByText(ui.letters.outgoing.uploadSignedScan)).toBeTruthy();
    const scanInput = container.querySelector('input[type="file"]')!;
    const scan = new File(['%PDF'], 'scan.pdf', { type: 'application/pdf' });
    fireEvent.change(scanInput, { target: { files: [scan] } });
    expect(uploadMutate).toHaveBeenCalledWith({ role: 'signed_scan', files: [scan] });
  });

  it('LetterPressButton (#464) вызывает мгновенную сдачу без формы и окно при наличии confirm_actor', () => {
    const onImmediate = vi.fn();
    const onOpen = vi.fn();
    const round: PressRoundView = {
      id: 'r-1',
      transitionId: 'tr-1',
      pressed: 1,
      total: 2,
      canSubmit: true,
      canWithdraw: false,
      canManage: false,
      myEntry: null,
      entries: [],
      quorum: { kind: 'all' },
      order: 'parallel',
    } as unknown as PressRoundView;

    const plainTransition = {
      id: 'tr-1',
      name: 'Ознакомлен',
      form: null,
      validators: [],
    } as unknown as WorkflowTransition;
    const { rerender } = render(
      <LetterPressButton
        transition={plainTransition}
        round={round}
        main
        isMobile={false}
        pending={false}
        baseClassName="btn"
        onPressImmediate={onImmediate}
        onOpenWindow={onOpen}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Ознакомлен/ }));
    expect(onImmediate).toHaveBeenCalledTimes(1);

    const formTransition = {
      id: 'tr-1',
      name: 'Подписать',
      form: { enabled: true, sections: [{ kind: 'confirm_actor' }] },
      validators: [],
    } as unknown as WorkflowTransition;
    rerender(
      <LetterPressButton
        transition={formTransition}
        round={round}
        main={false}
        isMobile={false}
        pending={false}
        baseClassName="btn"
        onPressImmediate={onImmediate}
        onOpenWindow={onOpen}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Подписать/ }));
    expect(onOpen).toHaveBeenCalledWith(formTransition);
  });

  it('LetterPressButton на мобильном сохраняет min-w-0 и truncate у главной кнопки (#1539)', () => {
    const round: PressRoundView = {
      id: 'r-1',
      transitionId: 'tr-1',
      pressed: 1,
      total: 2,
      canSubmit: true,
      canWithdraw: false,
      canManage: false,
      myEntry: null,
      entries: [],
      quorum: { kind: 'all' },
      order: 'parallel',
    } as unknown as PressRoundView;
    const transition = {
      id: 'tr-1',
      name: 'Очень длинное название главного перехода',
      form: null,
      validators: [],
    } as unknown as WorkflowTransition;
    render(
      <LetterPressButton
        transition={transition}
        round={round}
        main
        isMobile
        pending={false}
        baseClassName="btn"
        onPressImmediate={vi.fn()}
        onOpenWindow={vi.fn()}
      />,
    );
    const button = screen.getByRole('button', { name: /Очень длинное название/ });
    expect(button.className).toContain('min-w-0');
    expect(button.className).toContain('flex-1');
    expect(button.className).not.toContain('shrink-0');
    const label = button.querySelector('span.truncate');
    expect(label?.textContent).toBe('Очень длинное название главного перехода');
  });
});
