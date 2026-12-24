import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../core/database/prisma.service.js';
import { SearchIndexRepository } from './search-index.repository.js';

describe('SearchIndexRepository.removeByConversation (#1688)', () => {
  it('удаляет search_documents, чанки (включая messageIds) и состояние бэкфилла в транзакции', async () => {
    const $queryRaw = vi.fn().mockResolvedValue([
      { source_type: 'message', source_id: 'm1' },
      { source_type: 'other', source_id: 'o1' },
    ]);
    const $executeRaw = vi.fn().mockResolvedValue(1);
    const tx = { $queryRaw, $executeRaw };
    const $transaction = vi.fn(async (fn: (client: typeof tx) => Promise<number>) => fn(tx));
    const repo = new SearchIndexRepository({ $transaction } as unknown as PrismaService);

    const removed = await repo.removeByConversation('c1');

    expect(removed).toBe(2);
    // 2 вызова: предварительный SELECT для advisory-лока и DELETE ... RETURNING.
    expect($queryRaw).toHaveBeenCalledTimes(2);
    // 6 вызовов: advisory-лок, search_tombstones, search_chunks по messageIds, search_document_files, direct chunks и search_chat_backfill_state.
    expect($executeRaw).toHaveBeenCalledTimes(6);
  });

  it('продолжает батч-цикл по preview.length === 200 даже при параллельном удалении части строк (#1709)', async () => {
    const batch1 = Array.from({ length: 200 }, (_, i) => ({
      source_type: 'message',
      source_id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    }));
    const batch2 = [{ source_type: 'message', source_id: '00000000-0000-4000-8000-000000000999' }];
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce(batch1) // preview 1 (200)
      .mockResolvedValueOnce(batch1.slice(0, 199)) // RETURNING 1 (199 из-за параллельного удаления)
      .mockResolvedValueOnce(batch2) // preview 2 (1 < 200)
      .mockResolvedValueOnce(batch2); // RETURNING 2 (1)
    const $executeRaw = vi.fn().mockResolvedValue(1);
    const tx = { $queryRaw, $executeRaw };
    const $transaction = vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));
    const repo = new SearchIndexRepository({ $transaction } as unknown as PrismaService);

    const removed = await repo.removeByConversation('c-large');
    expect(removed).toBe(200);
    // 2 батч-транзакции + 1 финальная очистка direct/backfill_state.
    expect($transaction).toHaveBeenCalledTimes(3);
  });
});
