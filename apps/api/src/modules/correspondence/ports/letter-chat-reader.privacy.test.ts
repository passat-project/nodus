import { describe, expect, it, vi } from 'vitest';

import { LetterChatReaderProvider } from './letter-chat-reader.provider.js';

/**
 * Тесты приватности порта чата писем (ADR-0050, #1250): вынесены из
 * `letter-chat-reader.provider.test.ts` по правилу I5 (≤ 300 строк).
 */
describe('запрет хранения текста для бесед писем (ADR-0050, #1250)', () => {
  it('помечает конфиденциальные, удалённые и отсутствующие письма как textDenied', async () => {
    const openId = '00000000-0000-4000-8000-000000000311';
    const secretId = '00000000-0000-4000-8000-000000000312';
    const deletedId = '00000000-0000-4000-8000-000000000313';
    const missingId = '00000000-0000-4000-8000-000000000314';
    const letters = {
      visibilityRows: vi.fn(async () => [
        { id: openId, confidential: false, deletedAt: null },
        { id: secretId, confidential: true, deletedAt: null },
        { id: deletedId, confidential: false, deletedAt: new Date() },
      ]),
    };
    const provider = new LetterChatReaderProvider(letters as never);
    const denied = await provider.textDeniedLetterIds([openId, secretId, deletedId, missingId]);
    expect(denied.has(openId)).toBe(false);
    expect(denied.has(secretId)).toBe(true);
    expect(denied.has(deletedId)).toBe(true);
    expect(denied.has(missingId)).toBe(true);
  });

  it('visibleLetterIdsInProject скрывает черновик исходящего письма от канцелярии вне участников (#1510)', async () => {
    const draftId = '00000000-0000-4000-8000-000000000321';
    const regId = '00000000-0000-4000-8000-000000000322';
    const findMany = vi.fn().mockResolvedValue([
      {
        id: draftId,
        direction: 'outgoing',
        systemState: 'backlog',
        registeredAt: null,
        confidential: false,
        createdBy: 'author-1',
        registrarId: null,
        addresseeId: null,
        executorId: null,
        resolverId: null,
        signedById: null,
        participants: [],
      },
      {
        id: regId,
        direction: 'incoming',
        systemState: 'active',
        registeredAt: new Date(),
        confidential: false,
        createdBy: 'author-1',
        registrarId: 'clerk-1',
        addresseeId: 'boss-1',
        executorId: null,
        resolverId: null,
        signedById: null,
        participants: [],
      },
    ]);
    const provider = new LetterChatReaderProvider({} as never, undefined, {
      letter: { findMany },
    } as never);
    const visible = await provider.visibleLetterIdsInProject(
      { id: 'clerk-2', permissions: ['correspondence.register'] },
      'proj-1',
      [draftId, regId],
    );
    expect(visible).toEqual([regId]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ systemState: true, signedById: true }),
      }),
    );
  });

  it('publicProjectIdOf возвращает null для незарегистрированного письма проекта (W2-05)', async () => {
    const findDetailById = vi.fn().mockResolvedValueOnce({
      projectId: 'proj-1',
      confidential: false,
      deletedAt: null,
      registeredAt: null,
    });
    const provider = new LetterChatReaderProvider({ findDetailById } as never);
    await expect(provider.publicProjectIdOf('letter-unreg')).resolves.toBeNull();
  });

  it('projectIdAndClosed поддерживает tx и возвращает признак мягкого удаления (#2006)', async () => {
    const tx = {
      letter: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ projectId: 'p-secret', systemState: 'active', deletedAt: null })
          .mockResolvedValueOnce({
            projectId: 'p-secret',
            systemState: 'closed',
            deletedAt: new Date('2026-12-29T00:00:00Z'),
          })
          .mockResolvedValueOnce(null),
      },
    };
    const provider = new LetterChatReaderProvider({} as never);
    expect(await provider.projectIdAndClosed('l-1')).toBeNull();
    expect(await provider.projectIdAndClosed('l-1', tx as never)).toEqual({
      projectId: 'p-secret',
      closed: false,
      deleted: false,
    });
    expect(await provider.projectIdAndClosed('l-1', tx as never)).toEqual({
      projectId: 'p-secret',
      closed: true,
      deleted: true,
    });
    expect(await provider.projectIdAndClosed('l-1', tx as never)).toBeNull();
  });

  it('forwardPrivacyStates читает письма в tx под ORDER BY id ASC FOR SHARE (#2006)', async () => {
    const tx = {
      $queryRaw: vi.fn(async () => [
        { id: 'l-1', project_id: 'p-1', confidential: true, deleted_at: null },
      ]),
    };
    const provider = new LetterChatReaderProvider({} as never);
    expect(await provider.forwardPrivacyStates([], tx as never)).toEqual(new Map());
    const map = await provider.forwardPrivacyStates(['l-1', 'l-1'], tx as never);
    expect(map.get('l-1')).toEqual({ projectId: 'p-1', confidential: true, deleted: false });
  });
});
