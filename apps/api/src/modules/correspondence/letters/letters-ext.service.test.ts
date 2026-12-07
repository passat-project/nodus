import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { LettersExtRepository } from './letters-ext.repository.js';
import { LettersExtService } from './letters-ext.service.js';
import { LetterHoldersRepository } from './letter-holders.repository.js';

const U1 = '00000000-0000-4000-8000-000000000001';
const L1 = '10000000-0000-4000-8000-000000000001';
const L2 = '10000000-0000-4000-8000-000000000002';
const PF1 = '20000000-0000-4000-8000-000000000001';
const PRJ1 = '30000000-0000-4000-8000-000000000001';

describe('LettersExtService + LettersExtRepository.defaultJournalPage (#465)', () => {
  it('list вызывает defaultJournalPage для incoming с preset/portfolioId и возвращает курсор', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      { id: L1, s0: 0, s1: new Date('2026-12-01T10:00:00.000Z') },
      { id: L2, s0: 1, s1: new Date('2026-12-01T09:00:00.000Z') },
    ]);
    const extRepo = new LettersExtRepository({ $queryRaw: queryRaw } as never);
    const repo = { rowsByIds: vi.fn().mockResolvedValue([{ id: L1 }]) };
    const reads = { pageItems: vi.fn().mockResolvedValue([{ id: L1, requiresMyAction: true }]) };
    const customFields = { definitions: vi.fn().mockResolvedValue([]) };
    const catalog = { liveStageFlags: vi.fn().mockResolvedValue([]) };
    const counterparties = { searchIds: vi.fn().mockResolvedValue([]) };
    const projects = {
      visibleProjectIdsInPortfolio: vi.fn().mockResolvedValue([PRJ1]),
      viewScopeFor: vi.fn().mockResolvedValue({
        visibleProjectIds: [PRJ1],
        hiddenProjectIds: ['40000000-0000-4000-8000-000000000001'],
      }),
    };

    const service = new LettersExtService(
      extRepo,
      repo as never,
      reads as never,
      customFields as never,
      catalog as never,
      counterparties as never,
      projects as never,
    );
    const user = { id: U1, permissions: [Permission.CORRESPONDENCE_REGISTER] } as AuthUser;
    const cursor = encodeCursor({ o: [0, '2026-12-01T11:00:00.000Z'], id: L1 });

    const res = await service.list(user, {
      box: 'incoming',
      preset: 'action_required',
      portfolioId: PF1,
      cursor,
      limit: 1,
    });
    expect(res.items).toHaveLength(1);
    expect(res.nextCursor).not.toBeNull();
    expect(projects.visibleProjectIdsInPortfolio).toHaveBeenCalledWith(user, PF1);
    expect(projects.viewScopeFor).toHaveBeenCalledWith(user);

    // Проверка ветки box=new (без prioritySql, с курсором).
    await service.list(user, { box: 'new', cursor, limit: 1 });
    expect(queryRaw).toHaveBeenCalledTimes(2);

    // Невалидный кортеж курсора в defaultJournalPage → VALIDATION_FAILED (400, без 500 PostgreSQL).
    const badCursor = encodeCursor({ o: ['bad', 'not-a-date'], id: L1 });
    await expect(
      service.list(user, { box: 'incoming', cursor: badCursor, limit: 1 }),
    ).rejects.toThrow(/cursor/i);
    await expect(
      extRepo.defaultJournalPage({} as never, null, { o: [2, 'not-a-date'], id: L1 }, 10),
    ).rejects.toThrow(/Invalid cursor/i);
  });

  it('LetterHoldersRepository.heldLetterIds и letterIdsByUser возвращают держания без лишних запросов', async () => {
    const findMany = vi.fn().mockResolvedValue([{ letterId: L1 }]);
    const holdersRepo = new LetterHoldersRepository({ letterActionHolder: { findMany } } as never);
    expect([...(await holdersRepo.heldLetterIds(U1, []))]).toEqual([]);
    expect([...(await holdersRepo.heldLetterIds(U1, [L1, L2]))]).toEqual([L1]);
    expect(await holdersRepo.letterIdsByUser(U1)).toEqual([L1]);
  });
});
