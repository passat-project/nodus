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
});
