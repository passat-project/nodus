import { PROJECT_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ProjectSystemMessagesHandler } from './project-system-messages.handler.js';

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = 'u-actor',
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-proj-1',
    type,
    payload: { projectId: 'proj-1', ...payload },
    actorId,
    aggregateType: 'project',
    aggregateId: 'proj-1',
    createdAt: '2026-12-12T10:00:00.000Z',
  };
}

function setup(nodeChatId: string | null = 'conv-node-1') {
  const systemMessages = { post: vi.fn().mockResolvedValue(true) };
  const projectChat = {
    syncAll: vi.fn().mockResolvedValue({ channelId: 'conv-channel-1', chatId: 'conv-chat-1' }),
  };
  const nodeChatRepo = { findByNode: vi.fn().mockResolvedValue(nodeChatId) };
  const userProfiles = {
    findRefs: vi
      .fn()
      .mockResolvedValue([{ id: 'u2', displayName: 'Ковалёв Дмитрий Олегович', avatarUrl: null }]),
  };
  const registry = {
    definitions: vi.fn().mockResolvedValue([{ id: 'cf-3', name: 'Стадия П', type: 'text' }]),
  };
  const handler = new ProjectSystemMessagesHandler(
    systemMessages as never,
    projectChat as never,
    nodeChatRepo as never,
    userProfiles as never,
    undefined,
    registry as never,
  );
  return { handler, systemMessages, nodeChatRepo };
}

describe('ProjectSystemMessagesHandler (#733)', () => {
  it('пишет статус (вкл. авто-веху), действие, архив, поля и состав строго в project_chat', async () => {
    const { handler, systemMessages } = setup();

    await handler.handle(
      makeEvent(
        PROJECT_EVENTS.STAGE_CHANGED,
        { fromStageName: 'Проектирование', toStageName: 'Экспертиза', automation: true },
        null,
      ),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'conv-chat-1',
        actorId: null,
        block: expect.objectContaining({
          event: 'stage_changed',
          entity: 'project',
          automatic: true,
          systemActor: true,
        }),
      }),
    );

    await handler.handle(
      makeEvent(PROJECT_EVENTS.ACTION_PRESSED, {
        actionName: 'Передать на проверку',
        comment: 'Комплект готов',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'conv-chat-1',
        block: expect.objectContaining({ event: 'action_pressed', entity: 'project' }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { fields: ['code'], code: '2026-А', automatic: true }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, {
        fields: ['name', 'cf.cf-3'],
        name: 'ЖК Северный',
        archived: true,
        customFieldChanges: [{ fieldId: 'cf-3', from: 'П', to: 'С' }],
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-chat-1',
        suffix: 'archive',
        block: expect.objectContaining({ event: 'project_archived', archived: true }),
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: 'conv-chat-1',
        suffix: 'fields',
        block: expect.objectContaining({ event: 'fields_changed', entity: 'project' }),
      }),
    );

    await handler.handle(
      makeEvent(PROJECT_EVENTS.PARTICIPANTS_CHANGED, {
        reason: 'join',
        changedUserIds: ['u2'],
        changes: [{ userId: 'u2', action: 'added', from: null, to: 'manual' }],
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'conv-chat-1',
        block: expect.objectContaining({
          event: 'participants_changed',
          action: 'joined',
          userNames: ['Дмитрий Ковалёв'],
          systemActor: true,
        }),
      }),
    );
  });

  it('пишет события папки ТОЛЬКО если беседа папки уже существует (не создаёт пустой чат)', async () => {
    const missing = setup(null);
    await missing.handler.handle(
      makeEvent(PROJECT_EVENTS.NODE_UPDATED, { nodeId: 'node-1', fields: ['name'], name: 'АР' }),
    );
    await missing.handler.handle(
      makeEvent(PROJECT_EVENTS.NODE_ACTION_EXECUTED, {
        nodeId: 'node-1',
        nodeName: 'АР',
        actionId: 'a1',
        actionName: 'Выпустить',
      }),
    );
    expect(missing.systemMessages.post).not.toHaveBeenCalled();

    const existing = setup('conv-node-1');
    await existing.handler.handle(
      makeEvent(PROJECT_EVENTS.NODE_UPDATED, {
        nodeId: 'node-1',
        fields: ['name', 'code'],
        name: 'Конструктив',
        code: 'КР',
      }),
    );
    expect(existing.systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'conv-node-1',
        block: expect.objectContaining({ event: 'fields_changed', entity: 'node' }),
      }),
    );

    await existing.handler.handle(
      makeEvent(PROJECT_EVENTS.NODE_ACTION_EXECUTED, {
        nodeId: 'node-1',
        nodeName: 'Конструктив',
        actionId: 'a1',
        actionName: 'Выпустить',
      }),
    );
    expect(existing.systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        conversationId: 'conv-node-1',
        block: expect.objectContaining({ event: 'action_pressed', entity: 'node' }),
      }),
    );
  });
});
