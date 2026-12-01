import { describe, expect, it, vi } from 'vitest';
import {
  OUTGOING_FIELD_IDS,
  ui,
  type ExecuteLetterTransitionResult,
  type LetterDetail,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { buildExecuteBody } from '../../../shared/workflow/transition-window/build-execute-body.js';
import {
  missingLabel,
  sectionTitle,
} from '../../../shared/workflow/transition-window/window-labels.js';
import { letterWindowContextOf, toastLetterTransition } from './letter-transition-runner.js';

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

/** Минимальное исходящее письмо с настройкой подписантов компании. */
function makeOutgoing(overrides: Partial<LetterDetail> = {}): LetterDetail {
  return {
    id: 'l-out',
    direction: 'outgoing',
    stage: { id: 's-1', name: 'Черновик', order: 0, systemState: 'backlog', color: 'neutral' },
    responseDeadline: null,
    resolution: null,
    executor: null,
    addressee: null,
    project: null,
    observers: [],
    readers: [],
    customFields: {},
    customFieldRefs: [],
    defaultSigners: [
      { id: 'u-dir', displayName: 'Директор', avatarUrl: null },
      { id: 'u-zam', displayName: 'Заместитель', avatarUrl: null },
    ],
    ...overrides,
  } as unknown as LetterDetail;
}

describe('letterWindowContextOf и исходящие секции TransitionWindow (#464)', () => {
  it('предзаполняет OUTGOING_FIELD_IDS.signers и customFieldRefs из defaultSigners', () => {
    const ctx = letterWindowContextOf(makeOutgoing());
    expect(ctx.fields.customFields[OUTGOING_FIELD_IDS.signers]).toEqual(['u-dir', 'u-zam']);
    expect(ctx.customFieldRefs.map((r) => r.id)).toEqual(['u-dir', 'u-zam']);

    // Если подписанты уже заданы у письма — не перезатирает их.
    const existing = letterWindowContextOf(
      makeOutgoing({ customFields: { [OUTGOING_FIELD_IDS.signers]: ['u-custom'] } }),
    );
    expect(existing.fields.customFields[OUTGOING_FIELD_IDS.signers]).toEqual(['u-custom']);
  });

  it('buildExecuteBody сериализует delivery_mail, delivery_other и confirm_actor', () => {
    const ctx = letterWindowContextOf(makeOutgoing());
    const body = buildExecuteBody({
      sections: [
        { kind: 'confirm_actor', origin: 'form', required: true },
        { kind: 'delivery_mail', origin: 'form', required: true },
        { kind: 'delivery_other', origin: 'form', required: true },
      ],
      context: ctx,
      draft: {
        fields: ctx.fields,
        time: null,
        resultText: '',
        resultFiles: [],
        resultMessages: [],
        comment: '',
        registration: null,
        confirmActor: { method: 'paper', actorUserId: 'u-dir' },
        deliveryMail: {
          to: ['client@example.by'],
          subject: 'Исх-2026/1',
          body: 'Текст',
          attachmentIds: [],
        },
        deliveryOther: { sendMethodId: 'm-1', sentAt: '2026-12-01' },
      },
    });
    expect(body.form?.confirmActor).toEqual({ method: 'paper', actorUserId: 'u-dir' });
    expect(body.form?.deliveryMail?.to).toEqual(['client@example.by']);
    expect(body.form?.deliveryOther?.sendMethodId).toBe('m-1');
  });

  it('window-labels возвращает заголовки и подписи пропусков для новых секций #464', () => {
    expect(sectionTitle({ kind: 'delivery_mail', origin: 'form', required: true })).toBe(
      ui.letters.outgoing.sendMailTitle,
    );
    expect(sectionTitle({ kind: 'delivery_other', origin: 'form', required: true })).toBe(
      ui.letters.outgoing.sendMethodLabel,
    );
    expect(sectionTitle({ kind: 'confirm_actor', origin: 'form', required: true })).toBe(
      ui.letters.outgoing.signMethodLabel,
    );
    expect(missingLabel('delivery_mail')).toBe(ui.letters.outgoing.sendMailTitle);
    expect(missingLabel('delivery_other')).toBe(ui.letters.outgoing.sendMethodLabel);
    expect(missingLabel('confirm_actor')).toBe(ui.letters.outgoing.signMethodLabel);
  });

  it('toastLetterTransition выбирает тост для почты, иного способа, регистрации и закрытия', () => {
    const res = {
      letter: { regNumber: 'Исх-2026/1', direction: 'outgoing' },
    } as ExecuteLetterTransitionResult;
    toastLetterTransition(res, false, {
      form: { deliveryMail: { to: ['a@b.by'], subject: 'S', body: 'B', attachmentIds: [] } },
    });
    expect(toast.success).toHaveBeenLastCalledWith(ui.letters.outgoing.sentQueuedToast);

    toastLetterTransition(res, false, {
      form: { deliveryOther: { sendMethodId: 'm-1', sentAt: '2026-12-01' } },
    });
    expect(toast.success).toHaveBeenLastCalledWith(ui.letters.outgoing.sentOtherToast);

    toastLetterTransition(res, true);
    expect(toast.success).toHaveBeenLastCalledWith(
      `${ui.letters.pipeline.registeredToast} Исх-2026/1`,
    );

    toastLetterTransition(
      { letter: { regNumber: null, direction: 'incoming' } } as ExecuteLetterTransitionResult,
      true,
    );
    expect(toast.success).toHaveBeenLastCalledWith(ui.letters.pipeline.closedToast);
  });
});
