import { describe, expect, it, vi } from 'vitest';

import { LetterChatReaderProvider } from '../ports/letter-chat-reader.provider.js';
import { LetterSearchSourceProvider } from './letter-search-source.provider.js';

describe('LetterSearchSourceProvider tombstones и deletedLetterIds (#1264)', () => {
  it('возвращает tombstone для отсутствующих писем в load() и различает deleted/confidential', async () => {
    const prisma = { letter: { findMany: vi.fn(async () => []) } };
    const provider = new LetterSearchSourceProvider(
      prisma as never,
      { refs: vi.fn(async () => []) } as never,
    );
    expect(await provider.load([])).toEqual([]);
    expect(await provider.load(['l-missing'])).toEqual([
      expect.objectContaining({ type: 'letter', id: 'l-missing', deleted: true }),
    ]);

    const lettersRepo = {
      visibilityRows: vi.fn(async () => [
        { id: 'l-live-secret', deletedAt: null, confidential: true },
        { id: 'l-deleted', deletedAt: new Date(), confidential: false },
      ]),
    };
    const reader = new LetterChatReaderProvider(lettersRepo as never);
    expect(await reader.deletedLetterIds([])).toEqual(new Set());
    expect(await reader.deletedLetterIds(['l-live-secret', 'l-deleted', 'l-missing'])).toEqual(
      new Set(['l-deleted', 'l-missing']),
    );
  });
});
