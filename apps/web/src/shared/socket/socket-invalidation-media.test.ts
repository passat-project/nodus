// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { RealtimeEnvelope } from '@nodus/contracts';

import { createRealtimeInvalidator } from './socket-invalidation.js';

const CONV = '00000000-0000-4000-8000-0000000000c1';
const ME = '00000000-0000-4000-8000-000000000001';

/** Собирает минимальный шпион QueryClient для проверки стикеров и расшифровки голосовых. */
function fakeQueryClient() {
  const invalidateQueries = vi.fn();
  const setQueriesData = vi.fn();
  return {
    client: {
      invalidateQueries,
      getQueryData: vi.fn(() => undefined),
      setQueriesData,
      setQueryData: vi.fn(),
      getQueriesData: vi.fn(() => []),
      getQueryCache: vi.fn(() => ({ findAll: () => [] })),
    },
    invalidateQueries,
    setQueriesData,
  };
}

/** Оборачивает payload в стандартный конверт WS-события. */
function envelope(type: string, payload: Record<string, unknown>): RealtimeEnvelope {
  return { type, payload, seq: 1, ts: '2026-09-25T00:00:00.000Z' };
}

describe('socket-invalidation: стикеры (#318) и расшифровка голосовых (#1241)', () => {
  it('chat.sticker_* (#318): пикер паков и окно затронутого пака — по быстрому окну', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(envelope('chat.sticker_added', { packId: 'p-1', stickerId: 's-1' }));
    invalidator.handle(envelope('chat.sticker_pack_installed', { packId: 'p-1', userId: ME }));
    vi.advanceTimersByTime(700);
    const keys = invalidateQueries.mock.calls.map((c) => JSON.stringify(c[0].queryKey));
    expect(keys.sort()).toEqual(
      [
        JSON.stringify(['chat', 'stickers', 'packs']),
        JSON.stringify(['chat', 'stickers', 'packs', 'p-1']),
      ].sort(),
    );
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('chat.voice_transcribed (#1241): патчит вложение на месте без инвалидации ленты', () => {
    vi.useFakeTimers();
    const { client, invalidateQueries, setQueriesData } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope('chat.voice_transcribed', {
        conversationId: CONV,
        messageId: '00000000-0000-4000-8000-000000000011',
        attachmentId: '00000000-0000-4000-8000-000000000055',
        transcriptStatus: 'ready',
        transcriptText: 'Согласовано',
        transcriptionMs: 310,
      }),
    );
    vi.advanceTimersByTime(700);
    expect(setQueriesData).toHaveBeenCalledTimes(1);
    expect(invalidateQueries).not.toHaveBeenCalled();
    invalidator.dispose();
    vi.useRealTimers();
  });

  it('при chat.voice_transcribed(ready) без transcriptText ставит беседу на батч-инвалидацию (#1711)', () => {
    vi.useFakeTimers();
    const { client, setQueriesData, invalidateQueries } = fakeQueryClient();
    const invalidator = createRealtimeInvalidator(client as never);
    invalidator.handle(
      envelope('chat.voice_transcribed', {
        conversationId: CONV,
        messageId: '00000000-0000-4000-8000-000000000045',
        attachmentId: '00000000-0000-4000-8000-000000000056',
        transcriptStatus: 'ready',
        transcriptionMs: 280,
      }),
    );
    vi.advanceTimersByTime(700);
    expect(setQueriesData).not.toHaveBeenCalled();
    expect(invalidateQueries).toHaveBeenCalled();
    invalidator.dispose();
    vi.useRealTimers();
  });
});
