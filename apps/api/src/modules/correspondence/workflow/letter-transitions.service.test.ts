import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterTransitionsService } from './letter-transitions.service.js';

const REGISTRAR = {
  id: '22222222-2222-4222-8222-222222222222',
  displayName: 'Канцелярия',
  permissions: [Permission.CORRESPONDENCE_REGISTER],
} as unknown as AuthUser;

const LETTER_ID = '33333333-3333-4333-8333-333333333333';
const TRANSITION_ID = '44444444-4444-4444-8444-444444444444';

/** Unit-тесты сервиса переходов писем (проверка мягко удалённых писем под FOR UPDATE, W2-01/W2-16). */
describe('LetterTransitionsService', () => {
  it('execute отклоняет мягко удалённое письмо под FOR UPDATE и не вызывает engine.execute (W2-01)', async () => {
    const query = {
      visibleRow: vi.fn(async () => ({ id: LETTER_ID, deletedAt: null })),
      lockVisibleRow: vi.fn(async () => {
        throw DomainException.notFound('Letter not found');
      }),
      detail: vi.fn(),
    };
    const txRunner = {
      runRetryable: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    };
    const engine = { execute: vi.fn() };
    const service = new LetterTransitionsService(
      query as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      engine as never,
      { decorate: vi.fn() } as never,
    );

    await expect(service.execute(REGISTRAR, LETTER_ID, TRANSITION_ID, {})).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });

    expect(query.lockVisibleRow).toHaveBeenCalledTimes(1);
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('pressAction отклоняет мягко удалённое письмо под FOR UPDATE и не вызывает engine.pressAction (W2-01)', async () => {
    const query = {
      visibleRow: vi.fn(async () => ({ id: LETTER_ID, deletedAt: null })),
      lockVisibleRow: vi.fn(async () => {
        throw DomainException.notFound('Letter not found');
      }),
      detail: vi.fn(),
    };
    const txRunner = {
      runRetryable: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    };
    const engine = { pressAction: vi.fn() };
    const service = new LetterTransitionsService(
      query as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      engine as never,
      { decorate: vi.fn() } as never,
    );

    await expect(
      service.pressAction(REGISTRAR, LETTER_ID, TRANSITION_ID, {}),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    expect(query.lockVisibleRow).toHaveBeenCalledTimes(1);
    expect(engine.pressAction).not.toHaveBeenCalled();
  });
});
