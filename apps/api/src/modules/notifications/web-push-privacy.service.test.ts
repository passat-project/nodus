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

  it('маскирует конфиденциальные задачи без проекта (projectId=null), секретные проекты и ограниченные типы', async () => {
    const projectReader = {
      visibilityOf: vi.fn(async (id: string) => (id === 'proj-secret' ? 'secret' : 'open')),
    };
    const taskProjectReader = {
      projectIdOf: vi.fn(async (id: string) => {
        if (id === 'task-secret-proj') return 'proj-secret';
        if (id === 'task-restricted-type') return 'proj-open';
        if (id === 'task-open-proj') return 'proj-open';
        return null; // задача без проекта
      }),
      publicProjectIdOf: vi.fn(async (id: string) =>
        id === 'task-restricted-type' ? null : 'proj-open',
      ),
    };
    const taskChatReader = {
      confidentialTaskIds: vi.fn(
        async (ids: readonly string[]) => new Set(ids.filter((id) => id === 'task-conf-no-proj')),
      ),
      isPublicToProject: vi.fn(
        async (id: string) =>
          id !== 'task-conf-no-proj' &&
          id !== 'task-restricted-type' &&
          id !== 'task-restricted-no-proj',
      ),
    };
    const chatReader = {
      conversationRefs: vi.fn(async (ids: string[]) => [
        {
          id: ids[0]!,
          type: 'task',
          title: 'Чат задачи',
          taskId: 'task-conf-no-proj',
          letterId: null,
        },
      ]),
    };
    const service = new WebPushPrivacyService(
      undefined,
      taskProjectReader as never,
      projectReader as never,
      chatReader as never,
      taskChatReader as never,
    );

    // Конфиденциальная задача без проекта и её чат маскируются!
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-conf-no-proj',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await service.shouldMask({
        source_type: 'chat',
        source_id: 'conv-task-conf',
        conversation_id: 'conv-task-conf',
      }),
    ).toBe(true);
    // Обычная задача без проекта и обычная задача открытого проекта не маскируются
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-open-no-proj',
        conversation_id: null,
      }),
    ).toBe(false);
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-open-proj',
        conversation_id: null,
      }),
    ).toBe(false);
    // Секретный проект, задача в секретном проекте и задача ограниченного типа маскируются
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
        source_id: 'task-restricted-type',
        conversation_id: null,
      }),
    ).toBe(true);
    // Задача ограниченного типа БЕЗ проекта (projectId=null) также обязана маскироваться (W14-02).
    expect(
      await service.shouldMask({
        source_type: 'task',
        source_id: 'task-restricted-no-proj',
        conversation_id: null,
      }),
    ).toBe(true);
  });

  it('маскирует чаты конфиденциальных писем и каналы проектов, и работает строго fail-closed без портов/метаданных', async () => {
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
        if (ids[0] === 'conv-direct') {
          return [{ id: 'conv-direct', type: 'direct', title: null, taskId: null, letterId: null }];
        }
        return [];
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
    // Fail-closed: беседа не найдена
    expect(
      await service.shouldMask({
        source_type: 'chat',
        source_id: 'conv-missing',
        conversation_id: 'conv-missing',
      }),
    ).toBe(true);

    // Fail-closed: без портов письмо, задача и чат маскируются
    const noPorts = new WebPushPrivacyService();
    expect(
      await noPorts.shouldMask({
        source_type: 'letter',
        source_id: 'letter-any',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await noPorts.shouldMask({
        source_type: 'task',
        source_id: 'task-any',
        conversation_id: null,
      }),
    ).toBe(true);
    expect(
      await noPorts.shouldMask({
        source_type: 'chat',
        source_id: 'conv-any',
        conversation_id: 'conv-any',
      }),
    ).toBe(true);
  });
});
