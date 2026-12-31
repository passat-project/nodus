import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_NOTIFICATION_CATEGORIES, type DomainEvent } from '@nodus/contracts';

import { ReactionAddedHandler } from './reaction-added.handler.js';

const AUTHOR_ID = '11111111-1111-4111-8111-111111111111';
const REACTOR_ID = '22222222-2222-4222-8222-222222222222';
const CONV_ID = '33333333-3333-4333-8333-333333333333';
const MSG_ID = '44444444-4444-4444-8444-444444444444';

function makeEvent(overrides: Record<string, unknown> = {}): DomainEvent<{
  conversationId: string;
  messageId: string;
  emoji: string;
  userId: string;
  messageAuthorId?: string;
  messageSeq?: number;
  threadRootId?: string | null;
  messagePreview?: string | null;
  conversationTitle?: string | null;
  conversationType?: string;
}> {
  return {
    id: 'evt-1',
    type: 'chat.reaction_added',
    createdAt: '2026-12-30T10:00:00.000Z',
    aggregateType: 'conversation',
    aggregateId: CONV_ID,
    actorId: REACTOR_ID,
    payload: {
      conversationId: CONV_ID,
      messageId: MSG_ID,
      emoji: '👍',
      userId: REACTOR_ID,
      messageAuthorId: AUTHOR_ID,
      messageSeq: 12,
      threadRootId: null,
      messagePreview: 'Согласуйте фасад',
      conversationTitle: 'Согласование',
      conversationType: 'group',
      ...overrides,
    },
  };
}

function makeDeps(redis?: { status: string; set: ReturnType<typeof vi.fn> }) {
  const service = {
    stopRepeatsByReaction: vi.fn().mockResolvedValue(undefined),
    settingsForDelivery: vi.fn().mockResolvedValue({
      dndEnabled: false,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: {
        ...DEFAULT_NOTIFICATION_CATEGORIES,
        reactions: { bell: true, push: true, taskbar: false },
      },
    }),
    memberState: vi.fn().mockResolvedValue({
      userId: AUTHOR_ID,
      muted: false,
      mutedUntil: null,
      muteMode: 'all',
      following: true,
    }),
    conversationState: vi.fn().mockResolvedValue({
      type: 'group',
      title: 'Согласование',
      members: [
        { userId: AUTHOR_ID, muted: false, mutedUntil: null, muteMode: 'all', following: true },
      ],
    }),
    shouldMask: vi.fn().mockResolvedValue(false),
    actorRef: vi.fn().mockResolvedValue({
      id: REACTOR_ID,
      displayName: 'Борис Ночной',
      avatarUrl: null,
    }),
    shouldDeliverBatch: vi.fn().mockResolvedValue([true]),
  };
  const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
  const repo = {
    createFromEvent: vi
      .fn()
      .mockImplementation(async (rows: Record<string, unknown>[]) =>
        rows.map((r, i) => ({ ...r, seq: BigInt(i + 1), created_at: new Date(), read_at: null })),
      ),
    recordDeliveriesBatch: vi.fn().mockResolvedValue(undefined),
  };
  const tx = {};
  const txRunner = { run: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const handler = new ReactionAddedHandler(
    service as never,
    featureFlags as never,
    repo as never,
    txRunner as never,
    eventBus as never,
    redis as never,
  );
  return { handler, service, featureFlags, repo, txRunner, eventBus };
}

describe('ReactionAddedHandler (#1845)', () => {
  it('создаёт chat.reaction через кэш настроек и точечный memberState (silent=false, без выгрузки всей беседы)', async () => {
    const { handler, service, repo, eventBus } = makeDeps();
    await handler.handle(makeEvent());

    expect(service.stopRepeatsByReaction).toHaveBeenCalledWith(REACTOR_ID, MSG_ID);
    expect(service.memberState).toHaveBeenCalledWith(CONV_ID, AUTHOR_ID);
    expect(service.conversationState).not.toHaveBeenCalled();
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
    const inserted = repo.createFromEvent.mock.calls[0]![0][0];
    expect(inserted).toMatchObject({
      user_id: AUTHOR_ID,
      kind: 'chat.reaction',
      priority: 'medium',
      source_seq: 0n,
      actor_id: REACTOR_ID,
      preview: '👍 «Согласуйте фасад»',
      conversation_id: CONV_ID,
      conversation_title: 'Согласование',
      message_id: MSG_ID,
    });
    const dispatchCall = eventBus.emit.mock.calls[0]!;
    expect(dispatchCall[2]).toMatchObject({
      snapshot: expect.objectContaining({
        kind: 'chat.reaction',
        actorName: 'Борис Ночной',
        silent: false,
      }),
    });
    expect(dispatchCall[2].snapshot.masked).toBeUndefined();
  });

  it('пробрасывает masked=true для конфиденциальных бесед', async () => {
    const { handler, service, eventBus } = makeDeps();
    service.shouldMask.mockResolvedValueOnce(true);
    await handler.handle(makeEvent());
    expect(eventBus.emit.mock.calls[0]![2].snapshot.masked).toBe(true);
  });

  it('не создаёт уведомление по дефолту (bell=false, push=false, taskbar=false) и при замьюченной беседе', async () => {
    const { handler, service, repo } = makeDeps();
    service.settingsForDelivery.mockResolvedValueOnce({
      categories: DEFAULT_NOTIFICATION_CATEGORIES,
    });
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).not.toHaveBeenCalled();

    service.memberState.mockResolvedValueOnce({
      userId: AUTHOR_ID,
      muted: true,
      mutedUntil: null,
      following: true,
    });
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).not.toHaveBeenCalled();
  });

  it('создаёт chat.reaction, если для реакций включена только панель задач (bell=false, push=false, taskbar=true; #2081)', async () => {
    const { handler, service, repo, eventBus } = makeDeps();
    service.settingsForDelivery.mockResolvedValueOnce({
      dndEnabled: false,
      dndStart: '22:00',
      dndEnd: '08:00',
      pauseUntil: null,
      categories: {
        ...DEFAULT_NOTIFICATION_CATEGORIES,
        reactions: { bell: false, push: false, taskbar: true },
      },
    });
    service.shouldDeliverBatch.mockResolvedValueOnce([false]);

    await handler.handle(makeEvent());

    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledTimes(1);
    expect(eventBus.emit.mock.calls[0]![2]).toMatchObject({
      snapshot: expect.objectContaining({ kind: 'chat.reaction', silent: true }),
    });
  });

  it('антиспам-дедуп (Redis NX и локальный фолбэк) блокирует повтор при мигании реакцией в течение 10 мин', async () => {
    const redis = {
      status: 'ready',
      set: vi.fn().mockResolvedValueOnce('OK').mockResolvedValueOnce(null),
    };
    const { handler, repo } = makeDeps(redis);
    await handler.handle(makeEvent());
    await handler.handle(makeEvent());
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
    expect(redis.set).toHaveBeenCalledWith(
      `nodus:notify:reaction-dedup:${AUTHOR_ID}:${MSG_ID}:${REACTOR_ID}`,
      '1',
      'EX',
      600,
      'NX',
    );

    // Без Redis работает встроенный ограниченный TTL-кэш.
    const local = makeDeps();
    await local.handler.handle(makeEvent());
    await local.handler.handle(makeEvent());
    expect(local.repo.createFromEvent).toHaveBeenCalledTimes(1);
  });

  it('игнорирует собственную реакцию на своё сообщение', async () => {
    const { handler, repo } = makeDeps();
    await handler.handle(makeEvent({ userId: AUTHOR_ID, messageAuthorId: AUTHOR_ID }));
    expect(repo.createFromEvent).not.toHaveBeenCalled();
  });
});
