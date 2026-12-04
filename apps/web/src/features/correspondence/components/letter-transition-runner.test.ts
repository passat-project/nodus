import { describe, expect, it, vi } from 'vitest';
import {
  OUTGOING_FIELD_IDS,
  ui,
  type ExecuteLetterTransitionResult,
  type LetterDetail,
} from '@nodus/contracts';
import { toast } from 'sonner';

import { buildExecuteBody } from '../../../shared/workflow/transition-window/build-execute-body.js';
import { emptyDraft } from '../../../shared/workflow/transition-window/use-window-draft.js';
import {
  missingLabel,
  sectionTitle,
} from '../../../shared/workflow/transition-window/window-labels.js';
import {
  letterDefaultFormPrefillOf,
  letterWindowContextOf,
  toastLetterTransition,
} from './letter-transition-runner.js';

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
  it('предзаполняет OUTGOING_FIELD_IDS.signers через formPrefill, чтобы buildExecuteBody отправил их на сервер', () => {
    const letter = makeOutgoing();
    const ctx = letterWindowContextOf(letter);
    const prefill = letterDefaultFormPrefillOf(letter);
    // Базовый контекст остаётся пустым, а имена добавлены в customFieldRefs;
    // значение приходит в draft через prefill и уходит в diff buildExecuteBody.
    expect(ctx.fields.customFields[OUTGOING_FIELD_IDS.signers]).toBeUndefined();
    expect(ctx.customFieldRefs.map((r) => r.id)).toEqual(['u-dir', 'u-zam']);
    expect(prefill).toEqual({ [`cf.${OUTGOING_FIELD_IDS.signers}`]: ['u-dir', 'u-zam'] });

    const draft = emptyDraft(ctx, prefill);
    const body = buildExecuteBody({
      sections: [
        {
          kind: 'fields',
          fields: [`cf.${OUTGOING_FIELD_IDS.signers}`],
          elements: [],
          gateKeys: [],
          origin: 'form',
        },
      ],
      context: ctx,
      draft,
    });
    expect(body.form?.fields?.customFields?.[OUTGOING_FIELD_IDS.signers]).toEqual([
      'u-dir',
      'u-zam',
    ]);

    // Если подписанты уже заданы у письма — prefill не перезатирает их.
    const existingLetter = makeOutgoing({
      customFields: { [OUTGOING_FIELD_IDS.signers]: ['u-custom'] },
    });
    expect(letterDefaultFormPrefillOf(existingLetter)).toBeUndefined();
    expect(
      letterWindowContextOf(existingLetter).fields.customFields[OUTGOING_FIELD_IDS.signers],
    ).toEqual(['u-custom']);
  });

  it('buildExecuteBody сериализует delivery_mail, delivery_other и confirm_actor', () => {
    const ctx = letterWindowContextOf(makeOutgoing());
    const body = buildExecuteBody({
      sections: [
        { kind: 'confirm_actor', origin: 'form' },
        { kind: 'delivery_mail', origin: 'form' },
        { kind: 'delivery_other', origin: 'form' },
      ],
      context: ctx,
      draft: {
        ...emptyDraft(ctx),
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
    expect(sectionTitle({ kind: 'delivery_mail', origin: 'form' })).toBe(
      ui.letters.outgoing.sendMailTitle,
    );
    expect(sectionTitle({ kind: 'delivery_other', origin: 'form' })).toBe(
      ui.letters.outgoing.sendMethodLabel,
    );
    expect(sectionTitle({ kind: 'confirm_actor', origin: 'form' })).toBe(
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
