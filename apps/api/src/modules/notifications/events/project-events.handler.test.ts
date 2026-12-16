import { describe, expect, it, vi } from 'vitest';
import { PROJECT_EVENTS } from '@nodus/contracts';

import { ProjectStageNotifyHandler, projectStageNotices } from './project-events.handler.js';

describe('projectStageNotices (#1416)', () => {
  it('игнорирует фоновую миграцию публикации маршрута', () => {
    expect(
      projectStageNotices(
        {
          cause: 'workflow_migration',
          projectName: 'Договор А',
          toStageName: 'В работе',
          awaitingUserIds: ['u1'],
        },
        null,
      ),
    ).toEqual([]);
  });

  it('при ручной смене стадии уведомляет держателей новой стадии, исключая нажавшего', () => {
    const notices = projectStageNotices(
      {
        cause: 'transition',
        projectName: 'ЖК Рассвет',
        toStageName: 'Согласование',
        awaitingUserIds: ['manager-1', 'assistant-1'],
        managerId: 'manager-1',
        assistantIds: ['assistant-1'],
      },
      'manager-1',
    );
    expect(notices).toEqual([
      {
        userId: 'assistant-1',
        kind: 'project.action_required',
        subjectTitle: 'ЖК Рассвет',
        preview: 'Проект ожидает ручного перевода стадии: «Согласование»',
      },
    ]);
  });

  it('при автосмене стадии по схеме не глушит руководителя и шлёт тихое project.stage_changed остальному руководству', () => {
    const notices = projectStageNotices(
      {
        cause: 'transition',
        automation: true,
        projectName: 'Корпус №2',
        toStageName: 'Рабочая документация',
        awaitingUserIds: ['manager-1'],
        managerId: 'manager-1',
        assistantIds: ['assistant-1'],
      },
      'manager-1',
    );
    expect(notices).toEqual([
      {
        userId: 'manager-1',
        kind: 'project.action_required',
        subjectTitle: 'Корпус №2',
        preview: 'Проект ожидает ручного перевода стадии: «Рабочая документация»',
      },
      {
        userId: 'assistant-1',
        kind: 'project.stage_changed',
        subjectTitle: 'Корпус №2',
        preview: 'Стадия проекта переключена автоматически: «Рабочая документация»',
      },
    ]);
  });

  it('ProjectStageNotifyHandler.handle создаёт уведомления и диспатчит их при включённом флаге', async () => {
    const repo = {
      createFromEvent: vi.fn().mockResolvedValue([
        {
          id: 'n1',
          seq: 1n,
          user_id: 'assistant-1',
          priority: 'medium',
          kind: 'project.action_required',
          source_type: 'project',
          source_id: 'p1',
          source_seq: 0n,
          actor_id: 'manager-1',
          preview: 'ЖК Рассвет · Согласование',
          urgent_text: null,
          conversation_id: null,
          conversation_title: null,
          message_id: null,
          thread_root_id: null,
        },
      ]),
    };
    const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
    const eventBus = { emit: vi.fn().mockResolvedValue(undefined) };
    const featureFlags = {
      isEnabled: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
    };
    const notifications = {
      shouldDeliver: vi.fn().mockResolvedValue(true),
      shouldDeliverBatch: vi.fn().mockResolvedValue(new Map([['assistant-1', true]])),
    };

    const handler = new ProjectStageNotifyHandler(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      notifications as never,
    );

    const evt = {
      id: 'evt-1',
      type: PROJECT_EVENTS.STAGE_CHANGED,
      actorId: 'manager-1',
      payload: {
        projectId: 'p1',
        cause: 'transition',
        projectName: 'ЖК Рассвет',
        toStageName: 'Согласование',
        awaitingUserIds: ['manager-1', 'assistant-1'],
      },
    } as never;

    await handler.handle(evt);
    expect(txRunner.run).not.toHaveBeenCalled();

    await handler.handle(evt);
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
  });
});
