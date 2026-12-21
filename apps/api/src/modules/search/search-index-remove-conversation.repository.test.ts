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
    expect($queryRaw).toHaveBeenCalledTimes(1);
    // 4 вызова: по conversation_id, запись search_tombstones, по messageIds и очистка search_chat_backfill_state.
    expect($executeRaw).toHaveBeenCalledTimes(4);
  });
});
