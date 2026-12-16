import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WebPushQueue } from './web-push.queue.js';
import { WebPushWorker } from './web-push.worker.js';

describe('WebPushQueue и WebPushWorker (#1283, ADR-0064)', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...savedEnv, WEB_PUSH_ENABLED: 'false' };
    vi.clearAllMocks();
  });

  it('при WEB_PUSH_ENABLED=false очередь не подключается к Redis и работает как no-op (I11)', async () => {
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const queue = new WebPushQueue(logger as never);
    await expect(queue.enqueue('n-1', 0)).resolves.toBeUndefined();
    await expect(queue.onModuleDestroy()).resolves.toBeUndefined();
  });

  it('воркер пропускает отсутствующие и уже прочитанные уведомления и доставляет живые', async () => {
    const repo = { findRaw: vi.fn() };
    const webPush = {
      isConfigured: vi.fn().mockReturnValue(false),
      sendForNotification: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const worker = new WebPushWorker(repo as never, webPush as never, logger as never);

    // При выключенном Web Push onModuleInit не поднимает Redis-воркер
    worker.onModuleInit();

    repo.findRaw.mockResolvedValueOnce(null);
    expect(await worker.process('missing', 0)).toBe('skipped');

    repo.findRaw.mockResolvedValueOnce({ id: 'read-1', read_at: new Date() });
    expect(await worker.process('read-1', 0)).toBe('skipped');

    const liveRow = { id: 'live-1', read_at: null, priority: 'high' };
    repo.findRaw.mockResolvedValueOnce(liveRow);
    expect(await worker.process('live-1', 0)).toBe('processed');
    expect(webPush.sendForNotification).toHaveBeenCalledWith(liveRow, 0);

    await worker.onModuleDestroy();
  });

  it('перепроверяет memberState (snoozed/muted/lastReadSeq) и сохраняет chat.mention из правки (#1624)', async () => {
    const repo = { findRaw: vi.fn() };
    const webPush = {
      isConfigured: vi.fn().mockReturnValue(false),
      sendForNotification: vi.fn().mockResolvedValue(undefined),
    };
    const logger = { setContext: vi.fn(), warn: vi.fn() };
    const chatMembership = { memberState: vi.fn() };
    const worker = new WebPushWorker(
      repo as never,
      webPush as never,
      logger as never,
      chatMembership as never,
    );

    // 1. chat.message_edited пропускается сразу, даже без запроса к memberState.
    repo.findRaw.mockResolvedValueOnce({
      id: 'edit-1',
      kind: 'chat.message_edited',
      priority: 'medium',
      read_at: null,
      conversation_id: 'c1',
      user_id: 'u1',
    });
    expect(await worker.process('edit-1', 0)).toBe('skipped');
    expect(chatMembership.memberState).not.toHaveBeenCalled();

    // 2. Беседа snoozed для обычного сообщения → пропуск; для urgent → доставляется.
    repo.findRaw.mockResolvedValueOnce({
      id: 'snooze-1',
      kind: 'chat.direct_message',
      priority: 'high',
      read_at: null,
      conversation_id: 'c1',
      user_id: 'u1',
      source_seq: 10n,
      created_at: new Date('2026-12-16T10:05:00Z'),
    });
    chatMembership.memberState.mockResolvedValueOnce({
      userId: 'u1',
      muted: false,
      snoozed: true,
      lastReadSeq: 5,
      lastReadAt: '2026-12-16T10:00:00Z',
    });
    expect(await worker.process('snooze-1', 0)).toBe('skipped');

    // 3. Новое @упоминание, добавленное правкой в уже прочитанное сообщение (lastReadAt < created_at) → доставляется!
    const mentionFromEdit = {
      id: 'mention-edit-1',
      kind: 'chat.mention',
      priority: 'high',
      read_at: null,
      conversation_id: 'c1',
      user_id: 'u1',
      source_seq: 5n,
      created_at: new Date('2026-12-16T10:05:00Z'),
    };
    repo.findRaw.mockResolvedValueOnce(mentionFromEdit);
    chatMembership.memberState.mockResolvedValueOnce({
      userId: 'u1',
      muted: false,
      snoozed: false,
      lastReadSeq: 5,
      lastReadAt: '2026-12-16T10:00:00Z',
    });
    expect(await worker.process('mention-edit-1', 0)).toBe('processed');
    expect(webPush.sendForNotification).toHaveBeenCalledWith(mentionFromEdit, 0);

    // 4. То же @упоминание, если пользователь перечитал ПОСЛЕ правки (lastReadAt >= created_at) → пропуск.
    repo.findRaw.mockResolvedValueOnce(mentionFromEdit);
    chatMembership.memberState.mockResolvedValueOnce({
      userId: 'u1',
      muted: false,
      snoozed: false,
      lastReadSeq: 5,
      lastReadAt: '2026-12-16T10:06:00Z',
    });
    expect(await worker.process('mention-edit-1', 0)).toBe('skipped');
  });
});
