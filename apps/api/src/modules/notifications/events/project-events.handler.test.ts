import { describe, expect, it } from 'vitest';

import { projectStageNotices } from './project-events.handler.js';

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
        preview: 'ЖК Рассвет · Согласование',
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
        preview: 'Корпус №2 · Рабочая документация',
      },
      {
        userId: 'assistant-1',
        kind: 'project.stage_changed',
        preview: 'Корпус №2 · Рабочая документация',
      },
    ]);
  });
});
