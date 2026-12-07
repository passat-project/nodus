import { describe, expect, it, vi } from 'vitest';

import { WebPushPrivacyService } from './web-push-privacy.service.js';

describe('WebPushPrivacyService (fail-closed приватность push, #1283)', () => {
  it('маскирует конфиденциальные письма и пропускает открытые', async () => {
    const letterReader = {
      textDeniedLetterIds: vi.fn(
        async (ids: readonly string[]) => new Set(ids.filter((id) => id === 'letter-secret')),
      ),
    };
    const service = new WebPushPrivacyService(letterReader as never);

    expect(
      await service.shouldMask({
        source_type: 'letter',
        source_id: 'letter-secret',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'letter',
        source_id: 'letter-open',
        conversation_id: null,
      }),
    ).toBe(false);
  });

  it('маскирует секретные проекты, конфиденциальные задачи и задачи секретного проекта', async () => {
    const projectReader = {
      visibilityOf: vi.fn(async (id: string) => (id === 'proj-secret' ? 'secret' : 'open')),
    };
    const taskProjectReader = {
      projectIdOf: vi.fn(async (id: string) =>
        id === 'task-secret-proj' ? 'proj-secret' : id === 'task-conf' ? 'proj-open' : 'proj-open',
      ),
      publicProjectIdOf: vi.fn(async (id: string) => (id === 'task-conf' ? null : 'proj-open')),
    };
    const service = new WebPushPrivacyService(
      undefined,
      taskProjectReader as never,
      projectReader as never,
    );

    expect(
      await service.shouldMask({
        source_type: 'project',
        source_id: 'proj-secret',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'project',
        source_id: 'proj-open',
        conversation_id: null,
      }),
    ).toBe(false);
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-secret-proj',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-conf',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-open',
        conversation_id: null,
      }),
    ).toBe(false);
  });

  it('маскирует чаты конфиденциальных писем и каналы проектов, и срабатывает fail-closed при ошибке порта', async () => {
    const letterReader = {
      textDeniedLetterIds: vi.fn(async () => new Set(['letter-secret'])),
    };
    const chatReader = {
      conversationRefs: vi.fn(async (ids: string[]) => {
        if (ids[0] === 'conv-letter') {
          return [
            {
              id: 'conv-letter',
              type: 'letter',
              title: 'X',
              taskId: null,
              letterId: 'letter-secret',
            },
          ];
        }
        if (ids[0] === 'conv-proj') {
          return [
            { id: 'conv-proj', type: 'project_channel', title: 'P', taskId: null, letterId: null },
          ];
        }
        return [{ id: 'conv-direct', type: 'direct', title: null, taskId: null, letterId: null }];
      }),
    };
    const service = new WebPushPrivacyService(
      letterReader as never,
      undefined,
      undefined,
      chatReader as never,
    );

    expect(
      await service.shouldMask({
        source_type: 'chat',
        source_id: 'conv-letter',
        conversation_id: 'conv-letter',
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'chat',
        source_id: 'conv-proj',
        conversation_id: 'conv-proj',
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'chat',
        source_id: 'conv-direct',
        conversation_id: 'conv-direct',
      }),
    ).toBe(false);

    // Fail-closed: без letterReader письмо всегда маскируется
    const noPorts = new WebPushPrivacyService();
    expect(
      await noPorts.shouldMask({
        source_type: 'letter',
        source_id: 'letter-any',
        conversation_id: null,
      }),
    ).toBe(true);
  });
});
