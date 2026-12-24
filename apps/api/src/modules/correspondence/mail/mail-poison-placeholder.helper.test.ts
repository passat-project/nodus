import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import { createPoisonLetterPlaceholder } from './mail-poison-placeholder.helper.js';

/** Unit-тесты создания письма-заглушки для проблемного почтового UID (W2-09). */
describe('createPoisonLetterPlaceholder', () => {
  it('создаёт входящее письмо с mailParseIssue, эмитит LETTER_RECEIVED и сдвигает курсор', async () => {
    const repo = { create: vi.fn(async () => undefined) };
    const txRunner = { run: vi.fn(async (cb: (tx: unknown) => Promise<void>) => cb({})) };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const catalog = {
      resolveTypeByCode: vi.fn(async () => ({ id: 'type-1', workflowId: 'wf-1' })),
      liveStages: vi.fn(async () => [{ id: 'stage-1', isInitial: true, systemState: 'backlog' }]),
    };
    const dictionaries = { activeItemByCode: vi.fn(async () => ({ id: 'dict-email' })) };
    const audience = { registrarsRouting: vi.fn(async () => ({ audience: ['reg-1'] })) };
    const onLastUid = vi.fn(async () => undefined);

    await createPoisonLetterPlaceholder(
      {
        repo: repo as never,
        txRunner: txRunner as never,
        eventBus: eventBus as never,
        catalog: catalog as never,
        dictionaries: dictionaries as never,
        audience: audience as never,
        systemUserId: 'sys-1',
      },
      777n,
      onLastUid,
    );

    expect(repo.create).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        direction: 'incoming',
        source: 'mail',
        mailParseIssue: true,
        mailStorageIncomplete: true,
        receiptMethodId: 'dict-email',
      }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CORRESPONDENCE_EVENTS.LETTER_RECEIVED,
      expect.objectContaining({ source: 'mail', audience: ['reg-1'] }),
      expect.objectContaining({ actorId: 'sys-1', aggregateType: 'letter' }),
    );
    expect(onLastUid).toHaveBeenCalledWith(expect.anything(), 777n);
  });

  it('сдвигает курсор даже если системный тип письма не найден в каталоге', async () => {
    const repo = { create: vi.fn(async () => undefined) };
    const onLastUid = vi.fn(async () => undefined);

    await createPoisonLetterPlaceholder(
      {
        repo: repo as never,
        txRunner: { run: async (cb: (tx: unknown) => Promise<void>) => cb({}) } as never,
        eventBus: { emit: vi.fn() } as never,
        catalog: {
          resolveTypeByCode: vi.fn(async () => null),
          liveStages: vi.fn(async () => []),
        } as never,
        dictionaries: { activeItemByCode: vi.fn(async () => null) } as never,
        systemUserId: 'sys-1',
      },
      888n,
      onLastUid,
    );

    expect(repo.create).not.toHaveBeenCalled();
    expect(onLastUid).toHaveBeenCalledWith(expect.anything(), 888n);
  });
});
