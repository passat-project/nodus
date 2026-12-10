import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterFormApplier } from './letter-form.applier.js';
import type { LetterDetailRow } from '../letters/letter-row.js';

const UUID = '00000000-0000-4000-8000-0000000000e1';
const FIELD_ID = '00000000-0000-4000-8000-0000000000e4';
const ACTOR = { id: 'u', permissions: [] as string[] };
const REG_ACTOR = { id: 'u', permissions: [Permission.CORRESPONDENCE_REGISTER] };
const REG_AT = new Date('2026-10-01T08:00:00Z');

const row = {
  id: UUID,
  typeId: 'type-1',
  counterpartyId: null,
  signerId: null,
  theirNumber: null,
  theirDate: null,
  subject: null,
  receiptMethodId: null,
  projectId: null,
  addresseeId: null,
  responseDeadline: null,
  customFields: {},
} as unknown as LetterDetailRow;

const registration = {
  counterpartyId: '00000000-0000-4000-8000-000000000011',
  signerId: null,
  theirNumber: '123',
  theirDate: '2026-10-28',
  subject: 'Тема',
  receiptMethodId: '00000000-0000-4000-8000-000000000012',
  projectId: null,
  addresseeId: '00000000-0000-4000-8000-000000000013',
  responseDeadline: null,
  replyToLetterId: null,
};

const MAIN = [{ id: 'm1', role: 'main', inline: false }];

/** Собирает аппликатор окна регистрации (с опциональными моками для связи «ответ на»). */
function applierWith(
  attachments: { id: string; role: string; inline: boolean }[] = [],
  reply?: {
    targetId: string;
    targetConfidential: boolean;
    suggestionId: string;
    secretId?: string;
    customFields?: Record<string, unknown>;
    onUpdate?: (patch: Record<string, unknown>) => void;
    onApplyFields?: () => unknown[];
  },
) {
  const repo = {
    attachments: vi.fn(async () => attachments),
    update: vi.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) => {
      reply?.onUpdate?.(patch);
    }),
    hasReplyTo: vi.fn(async () => false),
    replyTargetById: vi.fn(async () => ({
      id: reply?.targetId,
      direction: 'outgoing',
      registeredAt: REG_AT,
      confidential: reply?.targetConfidential ?? false,
      registrarId: reply?.targetConfidential ? 'u' : null,
      addresseeId: null,
    })),
    findDetailById: vi.fn(async (id: string) => ({
      id,
      registeredAt: REG_AT,
      confidential: id === reply?.secretId || Boolean(reply?.targetConfidential),
      registrarId: id === reply?.secretId ? 'other' : reply?.targetConfidential ? 'u' : null,
      addresseeId: null,
      deletedAt: null,
    })),
    participants: vi.fn(async () => (reply?.targetConfidential ? [{ userId: 'u' }] : [])),
    linkReplyTo: vi.fn(async () => true),
  };
  const validator = {
    registration: vi.fn(async (_typeId: unknown, input: unknown) => ({
      values: { ...registration, replyToLetterId: reply?.targetId ?? null },
      extra: { confidential: null, attachedRefs: null },
      customFields: reply?.customFields ?? {
        ...((input as { customFields?: Record<string, unknown> } | null)?.customFields ?? {}),
      },
    })),
  };
  const fields = {
    lockedFieldIds: vi.fn(async () => new Set<string>()),
    applyFormulaValues: vi.fn(async () => reply?.onApplyFields?.() ?? []),
  };
  const threading = {
    suggestionBySubject: vi.fn(async () => ({
      id: reply?.suggestionId ?? '',
      regNumber: 'Исх-2026/9',
      subject: 'Секрет',
    })),
  };
  const applier = new LetterFormApplier(
    repo as never,
    validator as never,
    fields as never,
    threading as never,
    { replace: vi.fn(async () => void 0) } as never,
    { validate: vi.fn(async () => []) } as never,
  );
  return { applier, repo, validator, fields };
}

const applyReg = (applier: LetterFormApplier, letter = row, reg: unknown = {}, actor = ACTOR) =>
  applier.apply({} as never, letter, actor, { registration: reg });

describe('окно регистрации: флаг «Конфиденциально» и основной документ (#56, #646)', () => {
  it('включение флага попадает в fields — движок эмитит letter_updated', async () => {
    const { applier, validator } = applierWith([]);
    validator.registration.mockResolvedValueOnce({
      values: registration,
      extra: { confidential: true, attachedRefs: null },
      customFields: {},
    } as never);
    const applied = await applyReg(applier);
    expect(applied.fields.confidential).toEqual({ from: undefined, to: true });
  });

  it('файлы-кандидаты без выбора — 422 DomainException с пропуском mainDocument', async () => {
    const { applier } = applierWith([{ id: 'a1', role: 'attachment', inline: false }]);
    const error = await applyReg(applier).catch((e) => e);
    expect(error).toBeInstanceOf(DomainException);
    expect(error).toMatchObject({
      code: ErrorCode.LETTER_REGISTRATION_INVALID,
      details: { field: 'mainDocument', reason: 'required' },
    });
  });

  it('главный выбран (main или PDF-копия тела) — регистрация идёт', async () => {
    const withMain = applierWith([
      { id: 'a1', role: 'attachment', inline: false },
      { id: 'm1', role: 'main', inline: false },
    ]);
    await expect(applyReg(withMain.applier)).resolves.toBeDefined();
    const withBodyPdf = applierWith([{ id: 'p1', role: 'body_pdf', inline: false }]);
    await expect(applyReg(withBodyPdf.applier)).resolves.toBeDefined();
  });

  it('текст письма, исходник и inline — не кандидаты: регистрация без пропуска', async () => {
    const { applier, repo } = applierWith([
      { id: 'b1', role: 'body', inline: false },
      { id: 's1', role: 'source', inline: false },
      { id: 'i1', role: 'attachment', inline: true },
    ]);
    await applyReg(applier);
    expect(repo.update).toHaveBeenCalled();
  });

  it('текущие значения письма уходят базой в окно регистрации (#646)', async () => {
    const { applier, validator } = applierWith([]);
    const letter = {
      ...row,
      customFields: { 'field-a': 'поставлено PATCH' },
    } as unknown as LetterDetailRow;
    await applyReg(applier, letter);
    expect(validator.registration).toHaveBeenCalledWith(
      letter.typeId,
      {},
      ACTOR,
      expect.any(String),
      { 'field-a': 'поставлено PATCH' },
    );
  });
});

describe('формульная блокировка и атрибуты в окне регистрации (#632, #660, #1108)', () => {
  it('вписанное в окно значение формульного поля не сохраняется (values: {})', async () => {
    const kit = applierWith(MAIN);
    kit.fields.lockedFieldIds.mockResolvedValueOnce(new Set([FIELD_ID]));
    await applyReg(kit.applier, row, { customFields: { [FIELD_ID]: 'вписано' } });
    expect(kit.repo.update).toHaveBeenCalledWith(
      expect.anything(),
      row.id,
      expect.not.objectContaining({ customFields: expect.anything() }),
    );
    expect(kit.fields.applyFormulaValues).toHaveBeenCalledWith(expect.anything(), {
      letterId: row.id,
      values: {},
      actorId: 'u',
    });
  });

  it('незаблокированное поле пишется, ключ уходит в проверку блокировки и дифф cf.*', async () => {
    const kit = applierWith(MAIN);
    kit.fields.applyFormulaValues.mockResolvedValueOnce([
      { fieldId: FIELD_ID, from: null, to: 'обычное' },
    ] as never);
    const applied = await applyReg(kit.applier, row, { customFields: { [FIELD_ID]: 'обычное' } });
    expect(kit.fields.lockedFieldIds).toHaveBeenCalledWith(expect.anything(), row.id, [FIELD_ID]);
    expect(kit.fields.applyFormulaValues).toHaveBeenCalledWith(expect.anything(), {
      letterId: row.id,
      values: { [FIELD_ID]: 'обычное' },
      actorId: 'u',
    });
    expect(applied.fields[`cf.${FIELD_ID}`]).toEqual({ from: null, to: 'обычное' });
  });

  it('если applyFormulaValues вернул [], в applied.fields не добавляются ключи cf.*', async () => {
    const kit = applierWith(MAIN);
    kit.fields.applyFormulaValues.mockResolvedValueOnce([]);
    const applied = await applyReg(kit.applier, row, {
      customFields: { [FIELD_ID]: 'без изменений' },
    });
    expect(Object.keys(applied.fields).filter((key) => key.startsWith('cf.'))).toEqual([]);
  });

  it('очистка заполненного поля дефисом «—» передаёт null, а заблокированное формулой не очищается', async () => {
    const lockedId = '00000000-0000-4000-8000-0000000000e5';
    const kit = applierWith(MAIN);
    // prepareCreate отбрасывает маркеры-дефисы из итогового customFields.
    kit.validator.registration.mockResolvedValueOnce({
      values: registration,
      extra: { confidential: null, attachedRefs: null },
      customFields: {},
    });
    kit.fields.lockedFieldIds.mockResolvedValueOnce(new Set([lockedId]));
    kit.fields.applyFormulaValues.mockResolvedValueOnce([
      { fieldId: FIELD_ID, from: 'старое', to: null },
    ] as never);
    const letter = {
      ...row,
      customFields: { [FIELD_ID]: 'старое', [lockedId]: 'формула' },
    } as unknown as LetterDetailRow;

    const applied = await applyReg(kit.applier, letter, {
      customFields: { [FIELD_ID]: '—', [lockedId]: '—' },
    });
    expect(kit.fields.applyFormulaValues).toHaveBeenCalledWith(expect.anything(), {
      letterId: row.id,
      values: { [FIELD_ID]: null },
      actorId: 'u',
    });
    expect(applied.fields[`cf.${FIELD_ID}`]).toEqual({ from: 'старое', to: null });
    expect(applied.fields[`cf.${lockedId}`]).toBeUndefined();
  });

  it('окно без атрибутов проверку не зовёт', async () => {
    const kit = applierWith(MAIN);
    await applyReg(kit.applier);
    expect(kit.fields.lockedFieldIds).not.toHaveBeenCalled();
  });
});

describe('связь «ответ на» (#461, Р4; #1108)', () => {
  it('при поднятии confidential через replyToLetterId update(confidential: true) идёт ДО applyFormulaValues', async () => {
    const targetId = '00000000-0000-4000-8000-0000000000e9';
    const order: string[] = [];
    const { applier } = applierWith([], {
      targetId,
      targetConfidential: true,
      suggestionId: targetId,
      customFields: { [FIELD_ID]: 'значение' },
      onUpdate: (patch) =>
        order.push(patch.confidential === true ? 'update:confidential' : 'update:base'),
      onApplyFields: () => {
        order.push('applyFormulaValues');
        return [{ fieldId: FIELD_ID, from: null, to: 'значение' }];
      },
    });
    const outgoing = {
      ...row,
      direction: 'outgoing',
      confidential: false,
    } as unknown as LetterDetailRow;
    const applied = await applyReg(
      applier,
      outgoing,
      { customFields: { [FIELD_ID]: 'значение' } },
      REG_ACTOR,
    );
    expect(order).toEqual(['update:base', 'update:confidential', 'applyFormulaValues']);
    expect(applied.fields.confidential).toEqual({ from: false, to: true });
    expect(applied.fields[`cf.${FIELD_ID}`]).toEqual({ from: null, to: 'значение' });
  });

  it('невидимая конфиденциальная подсказка даёт suggestion_mismatch, не not_found', async () => {
    const secret = '00000000-0000-4000-8000-0000000000e3';
    const { applier, repo } = applierWith([], {
      targetId: '00000000-0000-4000-8000-0000000000e2',
      targetConfidential: false,
      suggestionId: secret,
      secretId: secret,
    });
    await expect(applyReg(applier, row, {}, REG_ACTOR)).rejects.toMatchObject({
      details: { reason: 'suggestion_mismatch' },
    });
    expect(repo.linkReplyTo).not.toHaveBeenCalled();
  });
});
