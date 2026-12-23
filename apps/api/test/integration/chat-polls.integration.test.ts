/* eslint-disable nodus-internal/max-lines-warn -- единый набор опросов (#1121, #1793): создание, голос, права и выгрузка на общей фикстуре */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, messageSchema, type ChatMessage } from '@nodus/contracts';

import { setupChatFixture, type ChatTestFixture, type ChatUser } from './chat-fixtures.js';

/** Опросы в чатах (#1121) на живом HTTP и БД: создание, голос, права,
 *  анонимность, закрытие, выгрузка и недоступность удалённого опроса. */
describe.skipIf(!process.env.DATABASE_URL)('chat: опросы (integration)', () => {
  let fx: ChatTestFixture<'alice' | 'bob' | 'carol'>;
  let alice: ChatUser;
  let bob: ChatUser;
  let carol: ChatUser;
  let nextConv = 0;

  beforeAll(async () => {
    fx = await setupChatFixture(['alice', 'bob', 'carol']);
    ({ alice, bob, carol } = fx.users);
  }, 120_000);

  afterAll(async () => {
    await fx?.cleanup();
  });

  async function makeGroup(): Promise<string> {
    nextConv += 1;
    const res = await fx.api(alice, 'POST', '/chat/conversations', {
      body: {
        type: 'group',
        title: `Опросы ${fx.runId}-${nextConv}`,
        memberIds: [bob.id, carol.id],
      },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  }

  async function createPoll(
    conv: string,
    poll: Record<string, unknown>,
    user: ChatUser = alice,
  ): Promise<ChatMessage> {
    const res = await fx.api(user, 'POST', `/chat/conversations/${conv}/messages`, {
      body: { text: '', poll },
    });
    expect(res.status).toBe(201);
    return messageSchema.parse(await res.json());
  }

  async function messageFor(user: ChatUser, conv: string, messageId: string): Promise<ChatMessage> {
    const res = await fx.api(user, 'GET', `/chat/conversations/${conv}/messages?limit=100`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: ChatMessage[] };
    const found = body.items.find((item) => item.id === messageId);
    expect(found).toBeDefined();
    return messageSchema.parse(found);
  }

  it('создание: сообщение kind=poll, строки БД, нулевые счётчики', async () => {
    const conv = await makeGroup();
    const message = await createPoll(conv, {
      question: 'Куда поедем?',
      options: ['Минск', 'Гомель'],
      multiple: false,
      anonymous: false,
      revote: true,
    });
    expect(message.kind).toBe('poll');
    expect(message.text).toBe('Куда поедем?');
    expect(message.poll?.totalVoters).toBe(0);
    expect(message.poll?.resultsVisible).toBe(true);
    const poll = await fx.prisma.messagePoll.findUnique({
      where: { messageId: message.id },
      include: { options: true },
    });
    expect(poll?.question).toBe('Куда поедем?');
    expect(poll?.options).toHaveLength(2);
  });

  it('в личной переписке опрос создать нельзя: 400 CHAT_POLL_DIRECT_FORBIDDEN (#1793)', async () => {
    const directRes = await fx.api(alice, 'POST', `/chat/conversations/direct/${bob.id}`);
    expect([200, 201]).toContain(directRes.status);
    const { id: conv } = (await directRes.json()) as { id: string };

    const res = await fx.api(alice, 'POST', `/chat/conversations/${conv}/messages`, {
      body: {
        text: '',
        poll: {
          question: 'Куда поедем?',
          options: ['Минск', 'Гомель'],
          multiple: false,
          anonymous: false,
          revote: true,
        },
      },
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(
      ErrorCode.CHAT_POLL_DIRECT_FORBIDDEN,
    );
    expect(await fx.prisma.message.count({ where: { conversationId: conv, kind: 'poll' } })).toBe(
      0,
    );
  });

  it('участник добавляет свой вариант: сразу в опросе, payload обновлён, дубль — 409', async () => {
    const conv = await makeGroup();
    const message = await createPoll(conv, {
      question: 'Что добавим?',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: false,
      revote: true,
      allowAddOptions: true,
    });

    const added = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${message.id}/poll/options`,
      { body: { text: '  Может быть  ' } },
    );
    expect(added.status).toBe(200);
    const addedDto = messageSchema.parse(await added.json());
    expect(addedDto.poll?.options.map((option) => option.text)).toContain('Может быть');

    const payload = await fx.prisma.message.findUnique({
      where: { id: message.id },
      select: { payload: true, editedAt: true },
    });
    expect(JSON.stringify(payload?.payload)).toContain('Может быть');
    expect(payload?.editedAt).toBeNull();

    const duplicate = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${message.id}/poll/options`,
      { body: { text: 'может быть' } },
    );
    expect(duplicate.status).toBe(409);
  });

  it('голос: счётчики, событие outbox, результаты после голоса; не голосовавший — без распределения', async () => {
    const conv = await makeGroup();
    const message = await createPoll(conv, {
      question: 'Где встречаемся?',
      options: ['Офис', 'Онлайн'],
      multiple: false,
      anonymous: false,
      revote: true,
    });
    const optionId = message.poll!.options[1]!.id;

    const voted = await fx.api(
      bob,
      'POST',
      `/chat/conversations/${conv}/messages/${message.id}/poll/vote`,
      {
        body: { optionIds: [optionId] },
      },
    );
    expect(voted.status).toBe(200);
    const votedDto = messageSchema.parse(await voted.json());
    expect(votedDto.poll?.totalVoters).toBe(1);
    expect(votedDto.poll?.options.find((option) => option.id === optionId)?.votes).toBe(1);
    expect(votedDto.poll?.resultsVisible).toBe(true);

    const carolView = await messageFor(carol, conv, message.id);
    expect(carolView.poll?.totalVoters).toBe(1);
    expect(carolView.poll?.totalVotes).toBe(0);
    expect(carolView.poll?.resultsVisible).toBe(false);
    expect(carolView.poll?.recentVoters.map((u) => u.id)).toEqual([bob.id]);
    expect(carolView.poll?.options.every((option) => option.votes === 0)).toBe(true);
    const votersAsCarol = await fx.api(
      carol,
      'GET',
      `/chat/conversations/${conv}/messages/${message.id}/poll/voters`,
    );
    expect(votersAsCarol.status).toBe(403);

    const event = await fx.prisma.event.findFirst({
      where: { type: 'chat.poll_vote', aggregateId: conv },
    });
    expect(event).not.toBeNull();

    const withdrawn = await fx.api(
      bob,
      'DELETE',
      `/chat/conversations/${conv}/messages/${message.id}/poll/vote`,
    );
    expect(withdrawn.status).toBe(200);
    const withdrawnDto = messageSchema.parse(await withdrawn.json());
    expect(withdrawnDto.poll?.myOptionIds).toEqual([]);
    expect(withdrawnDto.poll?.totalVoters).toBe(0);
  });

  it('переголосование и закрытие: настройки соблюдаются, права проверяются', async () => {
    const conv = await makeGroup();
    const locked = await createPoll(conv, {
      question: 'Закрытый выбор',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: false,
      revote: false,
    });
    const yes = locked.poll!.options[0]!.id;
    const no = locked.poll!.options[1]!.id;
    expect(
      (
        await fx.api(bob, 'POST', `/chat/conversations/${conv}/messages/${locked.id}/poll/vote`, {
          body: { optionIds: [yes] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fx.api(bob, 'POST', `/chat/conversations/${conv}/messages/${locked.id}/poll/vote`, {
          body: { optionIds: [no] },
        })
      ).status,
    ).toBe(409);

    expect(
      (await fx.api(bob, 'POST', `/chat/conversations/${conv}/messages/${locked.id}/poll/close`))
        .status,
    ).toBe(403);
    expect(
      (await fx.api(alice, 'POST', `/chat/conversations/${conv}/messages/${locked.id}/poll/close`))
        .status,
    ).toBe(200);
    expect(
      (
        await fx.api(carol, 'POST', `/chat/conversations/${conv}/messages/${locked.id}/poll/vote`, {
          body: { optionIds: [yes] },
        })
      ).status,
    ).toBe(409);
  });

  it('анонимный опрос: имена не отдаются, Excel — только автору, файл настоящий', async () => {
    const conv = await makeGroup();
    const message = await createPoll(conv, {
      question: 'Как вам формат?',
      options: ['Очно', 'Онлайн'],
      multiple: false,
      anonymous: true,
      revote: true,
    });
    expect(message.poll?.anonymous).toBe(true);
    const optionId = message.poll!.options[0]!.id;
    expect(
      (
        await fx.api(bob, 'POST', `/chat/conversations/${conv}/messages/${message.id}/poll/vote`, {
          body: { optionIds: [optionId] },
        })
      ).status,
    ).toBe(200);
    // Анонимность: журнал голоса не хранит actorId/ip/user-agent.
    let voteAudit: { actorId: string | null; ip: string | null; userAgent: string | null } | null =
      null;
    for (let attempt = 0; attempt < 20 && voteAudit === null; attempt += 1) {
      voteAudit = await fx.prisma.auditLog.findFirst({
        where: { action: 'chat.poll_vote', entityId: message.id },
        select: { actorId: true, ip: true, userAgent: true },
      });
      if (voteAudit === null) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(voteAudit).toMatchObject({ actorId: null, ip: null, userAgent: null });
    expect(
      (await fx.api(alice, 'GET', `/chat/conversations/${conv}/messages/${message.id}/poll/voters`))
        .status,
    ).toBe(403);
    expect(
      (
        await fx.api(
          bob,
          'GET',
          `/chat/conversations/${conv}/messages/${message.id}/poll/export.xlsx`,
        )
      ).status,
    ).toBe(403);

    const exported = await fx.api(
      alice,
      'GET',
      `/chat/conversations/${conv}/messages/${message.id}/poll/export.xlsx`,
    );
    expect(exported.status).toBe(200);
    expect(exported.headers.get('content-type')).toContain('spreadsheetml');
    const bytes = new Uint8Array(await exported.arrayBuffer());
    expect(String.fromCharCode(bytes[0]!, bytes[1]!)).toBe('PK');
    // Аудит выгрузки не теряется при потоковой отдаче (passthrough).
    let exportedAudit: { actorId: string | null } | null = null;
    for (let attempt = 0; attempt < 20 && exportedAudit === null; attempt += 1) {
      exportedAudit = await fx.prisma.auditLog.findFirst({
        where: { action: 'chat.poll_export', entityId: message.id },
        select: { actorId: true },
      });
      if (exportedAudit === null) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(exportedAudit?.actorId).toBe(alice.id);
  });

  it('удалённый опрос недоступен: голос/выгрузка — 404, в ленте его нет', async () => {
    const conv = await makeGroup();
    const message = await createPoll(conv, {
      question: 'Удаляемый',
      options: ['Да', 'Нет'],
      multiple: false,
      anonymous: false,
      revote: true,
    });
    expect(
      (await fx.api(alice, 'DELETE', `/chat/conversations/${conv}/messages/${message.id}`)).status,
    ).toBe(204);
    const optionId = message.poll!.options[0]!.id;
    expect(
      (
        await fx.api(bob, 'POST', `/chat/conversations/${conv}/messages/${message.id}/poll/vote`, {
          body: { optionIds: [optionId] },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fx.api(
          alice,
          'GET',
          `/chat/conversations/${conv}/messages/${message.id}/poll/export.xlsx`,
        )
      ).status,
    ).toBe(404);
    const feed = await fx.api(bob, 'GET', `/chat/conversations/${conv}/messages?limit=100`);
    const body = (await feed.json()) as { items: ChatMessage[] };
    expect(body.items.some((item) => item.id === message.id)).toBe(false);
  });
});
