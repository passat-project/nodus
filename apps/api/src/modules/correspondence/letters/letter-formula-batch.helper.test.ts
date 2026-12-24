import { describe, expect, it, vi } from 'vitest';

import { applyLetterFormulaBatch } from './letter-formula-batch.helper.js';

const txStub = {
  $executeRawUnsafe: vi.fn(async () => 0),
} as never;

/** Unit-тесты пакетной записи формул письма с SAVEPOINT fallback (W2-02/W2-23). */
describe('applyLetterFormulaBatch', () => {
  it('пишет все ячейки одним батчем и возвращает пустой набор ошибок при успехе', async () => {
    const fields = { applyFormulaValues: vi.fn(async () => []) };
    const log = { warn: vi.fn() };
    const failed = await applyLetterFormulaBatch(
      fields as never,
      log as never,
      txStub,
      '11111111-1111-4111-8111-111111111111',
      'u-1',
      { f1: 'a', f2: 'b' },
      [
        { fieldId: 'f1', value: 'a' },
        { fieldId: 'f2', value: 'b' },
      ],
    );
    expect(failed.size).toBe(0);
    expect(fields.applyFormulaValues).toHaveBeenCalledTimes(1);
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('при ошибке батча из одной ячейки сразу помечает её сбойной без повторной записи', async () => {
    const fields = {
      applyFormulaValues: vi.fn(async () => {
        throw new Error('bad value');
      }),
    };
    const log = { warn: vi.fn() };
    const failed = await applyLetterFormulaBatch(
      fields as never,
      log as never,
      txStub,
      '11111111-1111-4111-8111-111111111111',
      'u-1',
      { f1: 'a' },
      [{ fieldId: 'f1', value: 'a' }],
    );
    expect([...failed]).toEqual(['f1']);
    expect(fields.applyFormulaValues).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('при ошибке батча из нескольких ячеек откатывается к поштучной записи под SAVEPOINT', async () => {
    let call = 0;
    const fields = {
      applyFormulaValues: vi.fn(async () => {
        call += 1;
        if (call === 1 || call === 3) throw new Error('constraint');
        return [];
      }),
    };
    const log = { warn: vi.fn() };
    const failed = await applyLetterFormulaBatch(
      fields as never,
      log as never,
      txStub,
      '11111111-1111-4111-8111-111111111111',
      'u-1',
      { f1: 'ok', f2: 'bad' },
      [
        { fieldId: 'f1', value: 'ok' },
        { fieldId: 'f2', value: 'bad' },
      ],
    );
    expect([...failed]).toEqual(['f2']);
    expect(fields.applyFormulaValues).toHaveBeenCalledTimes(3);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('пробрасывает transient PostgreSQL deadlock (40P01) без проглатывания', async () => {
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const fields = {
      applyFormulaValues: vi.fn(async () => {
        throw deadlock;
      }),
    };
    await expect(
      applyLetterFormulaBatch(
        fields as never,
        { warn: vi.fn() } as never,
        txStub,
        '11111111-1111-4111-8111-111111111111',
        'u-1',
        { f1: 'a' },
        [{ fieldId: 'f1', value: 'a' }],
      ),
    ).rejects.toBe(deadlock);
  });
});
