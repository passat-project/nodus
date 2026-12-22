import { describe, expect, it, vi } from 'vitest';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterStageMover } from './letter-stage.mover.js';

describe('LetterStageMover — перепроверка контрагента и подписанта (W14-07)', () => {
  it('отклоняет регистрацию письма, если указанный контрагент удалён из справочника', async () => {
    const letters = { update: vi.fn() };
    const eventBus = { emit: vi.fn() };
    const counterparties = {
      refs: vi.fn().mockResolvedValue([]),
      contactRefs: vi.fn().mockResolvedValue([]),
    };
    const mover = new LetterStageMover(
      letters as never,
      eventBus as never,
      undefined,
      undefined,
      counterparties as never,
    );

    await expect(
      mover.apply(
        {} as never,
        {
          id: 'l-1',
          direction: 'outgoing',
          systemState: 'active',
          registeredAt: null,
          counterpartyId: 'cp-deleted',
          signerId: null,
        } as never,
        {
          id: 'st-2',
          code: 'registered',
          name: 'Зарегистрировано',
          systemState: 'active',
        } as never,
        'u-1',
        {
          cause: 'transition',
          transitionId: 'tr-1',
          numbering: {
            display: 'ИСХ-1',
            seriesId: 's-1',
            year: 2026,
            seq: 1,
            assignedAt: new Date(),
          },
        } as never,
      ),
    ).rejects.toBeInstanceOf(DomainException);
    expect(letters.update).not.toHaveBeenCalled();
  });
});
