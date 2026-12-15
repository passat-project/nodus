import { CHAT_EVENTS, CHAT_SYSTEM_AUTHOR_ID } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { SystemMessageService } from './system-message.service.js';

/** Создаёт сервис с моками всех зависимостей для проверки инвариантов `kind='system'`. */
function setup(overrides?: {
  chatEnabled?: boolean;
  conv?: { type: string; permissions: unknown; projectId: string | null } | null;
  inserted?: Record<string, unknown> | null;
}) {
  const tx = {};
  const txRunner = { run: vi.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)) };
  const writes = {
    allocateSeqs: vi.fn().mockResolvedValue(42n),
    insertMessage: vi.fn().mockResolvedValue(
      overrides?.inserted === undefined
        ? {
            id: 'msg-1',
            conversationId: 'conv-1',
            seq: 42n,
            authorId: 'user-1',
            clientMessageId: 'sys:evt-1',
            text: 'Задача просрочена',
            kind: 'system',
            payload: { kind: 'system', event: 'task_overdue', systemActor: true },
            createdAt: new Date('2026-12-12T10:00:00Z'),
          }
        : overrides.inserted,
    ),
    touchLastMessageAt: vi.fn(),
    lockTaskFilesBatch: vi.fn().mockResolvedValue(undefined),
    findSystemMessageForUpdate: vi.fn().mockResolvedValue(null),
    updateSystemMessagePayload: vi.fn().mockResolvedValue(null),
  };
  const conversations = {
    findTypeAndPermissions: vi
      .fn()
      .mockResolvedValue(
        overrides?.conv === undefined
          ? { type: 'task', permissions: {}, projectId: null }
          : overrides.conv,
      ),
    listMembers: vi.fn().mockResolvedValue([]),
  };
  const mapper = {
    toFreshDto: vi.fn().mockResolvedValue({
      id: 'msg-1',
      kind: 'system',
      seq: 42,
      text: 'Задача просрочена',
    }),
  };
  const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
  const featureFlags = { isEnabled: vi.fn().mockResolvedValue(overrides?.chatEnabled ?? true) };
  const logger = { setContext: vi.fn(), debug: vi.fn(), warn: vi.fn() };

  const service = new SystemMessageService(
    txRunner as never,
    writes as never,
    conversations as never,
    mapper as never,
    eventBus as never,
    featureFlags as never,
    logger as never,
  );
  return { service, writes, conversations, mapper, eventBus, featureFlags };
}

describe('SystemMessageService (#733)', () => {
  it('пишет kind=system, эмитит MESSAGE_SENT и НЕ вызывает touchLastMessageAt', async () => {
    const { service, writes, eventBus } = setup();
    const ok = await service.post({
      conversationId: 'conv-1',
      eventId: 'evt-1',
      actorId: 'user-1',
      block: { kind: 'system', event: 'chat_renamed', title: 'Новый чат' },
    });
    expect(ok).toBe(true);
    expect(writes.allocateSeqs).toHaveBeenCalledWith('conv-1', 1, expect.anything());
    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-1',
        authorId: 'user-1',
        clientMessageId: 'sys:evt-1',
        kind: 'system',
        text: 'Изменил название чата на «Новый чат»',
      }),
      expect.anything(),
    );
    expect(writes.touchLastMessageAt).not.toHaveBeenCalled();
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.MESSAGE_SENT,
      expect.objectContaining({ conversationId: 'conv-1', seq: 42, authorId: 'user-1' }),
      expect.objectContaining({ actorId: 'user-1' }),
    );
  });

  it('для системного актора ставит CHAT_SYSTEM_AUTHOR_ID и actorId=null в мета-событии', async () => {
    const { service, writes, eventBus } = setup();
    await service.post({
      conversationId: 'conv-1',
      eventId: 'evt-2',
      suffix: 'due',
      actorId: null,
      block: { kind: 'system', event: 'task_overdue', systemActor: true },
    });
    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        authorId: CHAT_SYSTEM_AUTHOR_ID,
        clientMessageId: 'sys:evt-2:due',
      }),
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.MESSAGE_SENT,
      expect.objectContaining({ authorId: CHAT_SYSTEM_AUTHOR_ID }),
      expect.objectContaining({ actorId: null }),
    );
  });

  it('возвращает false при выключенном фичефлаге, дубле вставки или удалённой беседе', async () => {
    const disabled = setup({ chatEnabled: false });
    expect(
      await disabled.service.post({
        conversationId: 'conv-1',
        eventId: 'e1',
        block: { kind: 'system', event: 'task_overdue', systemActor: true },
      }),
    ).toBe(false);

    const dup = setup({ inserted: null });
    expect(
      await dup.service.post({
        conversationId: 'conv-1',
        eventId: 'e2',
        block: { kind: 'system', event: 'task_overdue', systemActor: true },
      }),
    ).toBe(false);
    expect(dup.eventBus.emit).not.toHaveBeenCalled();

    const missing = setup({ conv: null });
    expect(
      await missing.service.post({
        conversationId: 'conv-1',
        eventId: 'e3',
        block: { kind: 'system', event: 'task_overdue', systemActor: true },
      }),
    ).toBe(false);
  });

  it('обрезает длинные пользовательские поля SystemBlock под лимиты схемы', async () => {
    const { service, writes } = setup();
    const ok = await service.post({
      conversationId: 'conv-1',
      eventId: 'evt-long',
      actorId: 'user-1',
      block: {
        kind: 'system',
        event: 'action_pressed',
        entity: 'letter',
        actionName: 'А'.repeat(120),
        stageName: 'Б'.repeat(120),
        comment: 'В'.repeat(800),
        lockReason: 'Г'.repeat(800),
      },
    });
    expect(ok).toBe(true);
    const payload = writes.insertMessage.mock.calls[0]?.[0]?.payload;
    expect(payload.actionName.length).toBeLessThanOrEqual(60);
    expect(payload.stageName.length).toBeLessThanOrEqual(60);
    expect(payload.comment.length).toBeLessThanOrEqual(500);
    expect(payload.lockReason.length).toBeLessThanOrEqual(500);
  });

  it('upsertTaskFilesBatch: берёт advisory lock, дописывает пачку с silent: true и игнорирует дубль fileId (#495)', async () => {
    const file1 = '11111111-1111-4111-8111-111111111111';
    const file2 = '22222222-2222-4222-8222-222222222222';
    const batchId = '33333333-3333-4333-8333-333333333333';
    const now = new Date('2026-12-15T10:05:00Z');
    const existingRow = {
      id: 'msg-batch',
      conversationId: 'conv-1',
      seq: 15n,
      authorId: 'user-1',
      clientMessageId: `sys:task-files:task-1:${batchId}`,
      text: 'Прикрепил файл к задаче: a.pdf',
      kind: 'system',
      payload: {
        kind: 'system',
        event: 'task_files_changed',
        entity: 'task',
        action: 'added',
        files: [{ fileId: file1, name: 'a.pdf' }],
      },
      createdAt: new Date('2026-12-15T10:00:00Z'),
    };
    const { service, writes, eventBus } = setup();
    writes.findSystemMessageForUpdate.mockResolvedValue(existingRow);

    // Дубль file1 → no-op без UPDATE и без MESSAGE_EDITED.
    expect(
      await service.upsertTaskFilesBatch({
        conversationId: 'conv-1',
        taskId: 'task-1',
        eventId: 'evt-dup',
        actorId: 'user-1',
        batchId,
        file: { fileId: file1, name: 'a.pdf' },
        createdAt: now,
      }),
    ).toBe(false);
    expect(writes.lockTaskFilesBatch).toHaveBeenCalledWith('conv-1', batchId, expect.anything());
    expect(writes.allocateSeqs).not.toHaveBeenCalled();
    expect(writes.updateSystemMessagePayload).not.toHaveBeenCalled();
    expect(eventBus.emit).not.toHaveBeenCalled();

    // Новый file2 в окне 10 мин → UPDATE + MESSAGE_EDITED { silent: true }, 0 дыр seq.
    expect(
      await service.upsertTaskFilesBatch({
        conversationId: 'conv-1',
        taskId: 'task-1',
        eventId: 'evt-2',
        actorId: 'user-1',
        batchId,
        file: { fileId: file2, name: 'b.docx' },
        createdAt: now,
      }),
    ).toBe(true);
    expect(writes.allocateSeqs).not.toHaveBeenCalled();
    expect(writes.updateSystemMessagePayload).toHaveBeenCalledTimes(1);
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      CHAT_EVENTS.MESSAGE_EDITED,
      expect.objectContaining({
        conversationId: 'conv-1',
        messageId: 'msg-batch',
        seq: 15,
        silent: true,
      }),
      expect.anything(),
    );

    // Старше 10 мин → новая строка с clientMessageId = 'sys:evt-late'.
    writes.insertMessage.mockClear();
    expect(
      await service.upsertTaskFilesBatch({
        conversationId: 'conv-1',
        taskId: 'task-1',
        eventId: 'evt-late',
        actorId: 'user-1',
        batchId,
        file: { fileId: file2, name: 'late.pdf' },
        createdAt: new Date('2026-12-15T10:15:00Z'),
      }),
    ).toBe(true);
    expect(writes.insertMessage).toHaveBeenCalledWith(
      expect.objectContaining({ clientMessageId: 'sys:evt-late' }),
      expect.anything(),
    );
  });
});
