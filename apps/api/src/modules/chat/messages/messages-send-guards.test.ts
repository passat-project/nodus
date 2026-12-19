import { describe, expect, it, vi } from 'vitest';

import { applyMessageEditMutation } from './messages-send-guards.js';

const CONV = '11111111-1111-4111-8111-111111111111';
const ROOT = '22222222-2222-4222-8222-222222222222';
const REPLY = '33333333-3333-4333-8333-333333333333';
const ME = '44444444-4444-4444-8444-444444444444';
const PEER = '55555555-5555-4555-8555-555555555555';
const TX = 'tx-handle' as never;

function makeDeps(maxThreadSeq: bigint) {
  const upsert = vi.fn(async () => undefined);
  const updateEditText = vi.fn(async (_c, id, _u, text) => ({
    id,
    seq: id === ROOT ? 2n : 5n,
    text,
    authorId: ME,
    threadRootId: id === ROOT ? null : ROOT,
    editedAt: new Date(),
  }));
  return {
    deps: {
      vault: { applyMessageEdited: vi.fn(async () => undefined) },
      lifecycle: { updateEditText },
      messages: { findMaxThreadSeq: vi.fn(async () => maxThreadSeq) },
      threadParticipants: { upsert } as never,
      eventBus: { emit: vi.fn(async () => undefined) },
    },
    upsert,
  };
}

describe('applyMessageEditMutation — watermark наблюдателя при правке с @упоминанием (#1677)', () => {
  it('правка корневого поста ставит watermark на maxThreadSeq (не поднимает старые ответы)', async () => {
    const { deps, upsert } = makeDeps(25n);
    await applyMessageEditMutation(deps as never, TX, {
      conversationId: CONV,
      messageId: ROOT,
      userId: ME,
      message: { id: ROOT, seq: 2n, text: 'старый пост', threadRootId: null } as never,
      body: { text: 'обновлённый пост @peer' },
      attachmentsChanged: { changed: false, delta: {} as never },
      mentionMatches: [PEER],
      nextMentioned: [PEER],
      previousEver: [],
      everMentioned: [PEER],
      directNewMentioned: [PEER],
    });
    expect(upsert).toHaveBeenCalledWith(ROOT, PEER, 'mentioned', TX, 25n);
  });

  it('правка старого ответа (seq < maxThreadSeq) ставит watermark на maxThreadSeq', async () => {
    const { deps, upsert } = makeDeps(25n);
    await applyMessageEditMutation(deps as never, TX, {
      conversationId: CONV,
      messageId: REPLY,
      userId: ME,
      message: { id: REPLY, seq: 5n, text: 'старый ответ', threadRootId: ROOT } as never,
      body: { text: 'правка @peer' },
      attachmentsChanged: { changed: false, delta: {} as never },
      mentionMatches: [PEER],
      nextMentioned: [PEER],
      previousEver: [],
      everMentioned: [PEER],
      directNewMentioned: [PEER],
    });
    expect(upsert).toHaveBeenCalledWith(ROOT, PEER, 'mentioned', TX, 25n);
  });

  it('правка последнего ответа (seq === maxThreadSeq) ставит watermark на seq - 1', async () => {
    const { deps, upsert } = makeDeps(5n);
    await applyMessageEditMutation(deps as never, TX, {
      conversationId: CONV,
      messageId: REPLY,
      userId: ME,
      message: { id: REPLY, seq: 5n, text: 'последний ответ', threadRootId: ROOT } as never,
      body: { text: 'правка @peer' },
      attachmentsChanged: { changed: false, delta: {} as never },
      mentionMatches: [PEER],
      nextMentioned: [PEER],
      previousEver: [],
      everMentioned: [PEER],
      directNewMentioned: [PEER],
    });
    expect(upsert).toHaveBeenCalledWith(ROOT, PEER, 'mentioned', TX, 4n);
  });
});
