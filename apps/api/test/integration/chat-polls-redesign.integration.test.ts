import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messageSchema, type ChatMessage } from '@nodus/contracts';

import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/** Интеграционные проверки редизайна опросов (#1359): настройка
 *  `allowAddOptions`, батч-аватары `recentVoters`/`sampleVoters` и `nonVoters`. */
describe.skipIf(!process.env.DATABASE_URL)('chat: опросы — редизайн (#1359)', () => {
  let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
  let alice: ChatUser;
  let bob: ChatUser;
  let carol: ChatUser;

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob', 'carol']);
    ({ alice, bob, carol } = fx.users);
  }, 120_000);

  afterAll(async () => {
    await fx?.cleanup();
  });

  async function makeGroup(suffix: string): Promise<string> {
    const res = await fx.api(alice, 'POST', '/chat/conversations', {
      body: {
        type: 'group',
        title: `Опросы 1359 ${fx.runId}-${suffix}`,
        memberIds: [bob.id, carol.id],
      },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function createPoll(conv: string, poll: Record<string, unknown>): Promise<ChatMessage> {
    const res = await fx.api(alice, 'POST', `/chat/conversations/${conv}/messages`, {
      body: { text: '', poll },
    });
    expect(res.status).toBe(201);
    return messageSchema.parse(await res.json());
  }

  it('allowAddOptions=false и анонимный опрос отклоняют POST /poll/options с 403', async () => {
    const conv = await makeGroup('add-lock');
    const locked = await createPoll(conv, {
      question: 'Без своих вариантов',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: false,
      revote: true,
      allowAddOptions: false,
    });
    expect(locked.poll?.canAddOption).toBe(false);
    const resLocked = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${locked.id}/poll/options`,
      { body: { text: 'Свой вариант' } },
    );
    expect(resLocked.status).toBe(403);

    const anon = await createPoll(conv, {
      question: 'Анонимный без своих вариантов',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: true,
      revote: true,
      allowAddOptions: true,
    });
    expect(anon.poll?.allowAddOptions).toBe(false);
    const resAnon = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${anon.id}/poll/options`,
      { body: { text: 'Свой вариант' } },
    );
    expect(resAnon.status).toBe(403);
  });

  it('recentVoters в ленте, sampleVoters по вариантам и nonVoters в GET /poll/voters', async () => {
    const conv = await makeGroup('voters');
    const created = await createPoll(conv, {
      question: 'Когда встреча?',
      options: ['Утром', 'Вечером'],
      multiple: false,
      anonymous: false,
      revote: true,
      allowAddOptions: false,
    });
    const optionId = created.poll!.options[0]!.id;
    const voted = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${created.id}/poll/vote`,
      { body: { optionIds: [optionId] } },
    );
    expect(voted.status).toBe(200);

    const listRes = await fx.api(carol, 'GET', `/chat/conversations/${conv}/messages?limit=50`);
    const listBody = (await listRes.json()) as { items: ChatMessage[] };
    const forCarol = messageSchema.parse(listBody.items.find((item) => item.id === created.id));
    expect(forCarol.poll?.recentVoters.map((u) => u.id)).toEqual([bob.id]);
    expect(forCarol.poll?.options.every((o) => o.sampleVoters.length === 0)).toBe(true);

    const votersRes = await fx.api(
      alice,
      'GET',
      `/chat/conversations/${conv}/messages/${created.id}/poll/voters`,
    );
    expect(votersRes.status).toBe(200);
    const votersBody = (await votersRes.json()) as {
      items: Array<{ user: { id: string } }>;
      nonVoters: Array<{ id: string }>;
    };
    expect(votersBody.items.map((item) => item.user.id)).toEqual([bob.id]);
    expect(votersBody.nonVoters.map((u) => u.id).sort()).toEqual([alice.id, carol.id].sort());
  });
});
