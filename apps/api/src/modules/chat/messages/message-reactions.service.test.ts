import { describe, expect, it, vi } from 'vitest';
import { CHAT_EVENTS, ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  MAX_UNIQUE_REACTIONS_PER_MESSAGE,
  MAX_USER_REACTIONS_PER_MESSAGE,
  MessageReactionsService,
} from './message-reactions.service.js';

/** Модульные тесты `MessageReactionsService` (#1711): лимиты реакций под блокировкой FOR UPDATE. */
describe('MessageReactionsService (#1711)', () => {
  function makeDeps(stats: {
    userCount: number;
    uniqueEmojiCount: number;
    userHasEmoji: boolean;
    emojiExists: boolean;
  }) {
    const tx = {} as TransactionClient;
    const message = { id: 'm-1', kind: 'text', deletedAt: null, obliterated: false };
    const messages = {
      findByIdInConversation: vi.fn(async () => message),
      findByIdInConversationForUpdate: vi.fn(async () => message),
    };
    const reactionsRepo = {
      countStatsForMessage: vi.fn(async () => stats),
      addReaction: vi.fn(async () => true),
      removeReaction: vi.fn(async () => true),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'member' })),
      listMembers: vi.fn(async () => []),
    };
    const txRunner = {
      run: vi.fn(async <T>(fn: (client: TransactionClient) => Promise<T>) => fn(tx)),
    };
    const eventBus = { emit: vi.fn(async () => undefined) };
    const service = new MessageReactionsService(
      messages as never,
      reactionsRepo as never,
      conversations as never,
      txRunner as never,
      eventBus as never,
    );
    return { service, tx, messages, reactionsRepo, eventBus };
  }

  it('отклоняет добавление новой реакции при достижении лимита на пользователя (10)', async () => {
    const { service, reactionsRepo } = makeDeps({
      userCount: MAX_USER_REACTIONS_PER_MESSAGE,
      uniqueEmojiCount: 10,
      userHasEmoji: false,
      emojiExists: false,
    });
    await expect(
      service.toggleReaction('u-1', 'c-1', 'm-1', { emoji: '🔥', remove: false }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(reactionsRepo.addReaction).not.toHaveBeenCalled();
  });

  it('отклоняет добавление нового уникального эмодзи при достижении потолка 50, но разрешает поддержать уже существующий', async () => {
    const blocked = makeDeps({
      userCount: 1,
      uniqueEmojiCount: MAX_UNIQUE_REACTIONS_PER_MESSAGE,
      userHasEmoji: false,
      emojiExists: false,
    });
    await expect(
      blocked.service.toggleReaction('u-1', 'c-1', 'm-1', { emoji: '🚀', remove: false }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    const allowed = makeDeps({
      userCount: 1,
      uniqueEmojiCount: MAX_UNIQUE_REACTIONS_PER_MESSAGE,
      userHasEmoji: false,
      emojiExists: true,
    });
    await allowed.service.toggleReaction('u-1', 'c-1', 'm-1', { emoji: '👍', remove: false });
    expect(allowed.messages.findByIdInConversationForUpdate).toHaveBeenCalled();
    expect(allowed.reactionsRepo.addReaction).toHaveBeenCalledWith('m-1', 'u-1', '👍', allowed.tx);
    expect(allowed.eventBus.emit).toHaveBeenCalledWith(
      allowed.tx,
      CHAT_EVENTS.REACTION_ADDED,
      expect.objectContaining({ emoji: '👍' }),
      expect.anything(),
    );
  });

  it('разрешает снятие реакции даже при заполненных лимитах', async () => {
    const { service, reactionsRepo } = makeDeps({
      userCount: MAX_USER_REACTIONS_PER_MESSAGE,
      uniqueEmojiCount: MAX_UNIQUE_REACTIONS_PER_MESSAGE,
      userHasEmoji: true,
      emojiExists: true,
    });
    await service.toggleReaction('u-1', 'c-1', 'm-1', { emoji: '👍', remove: true });
    expect(reactionsRepo.countStatsForMessage).not.toHaveBeenCalled();
    expect(reactionsRepo.removeReaction).toHaveBeenCalled();
  });
});
