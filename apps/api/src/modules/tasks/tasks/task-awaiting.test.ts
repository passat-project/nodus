import { describe, expect, it } from 'vitest';
import type { UserRef } from '@nodus/contracts';

import { buildTaskAwaiting } from './task-awaiting.helper.js';

const ref = (id: string, displayName: string): UserRef => ({ id, displayName, avatarUrl: null });
const REFS = new Map<string, UserRef>([
  ['u1', ref('u1', 'Шайдерова Валерия')],
  ['u2', ref('u2', 'Директор Иван')],
  ['u3', ref('u3', 'Главспец Пётр')],
]);

describe('buildTaskAwaiting (#2018)', () => {
  it('для закрытой задачи всегда возвращает null', () => {
    expect(
      buildTaskAwaiting({
        systemState: 'closed',
        stageId: 'st-1',
        actionHolderUserIds: ['u1'],
        refs: REFS,
      }),
    ).toBeNull();
  });

  it('без открытого PressRound: 1 живой держатель → single, несколько → any, уволенные отбрасываются', () => {
    expect(
      buildTaskAwaiting({
        systemState: 'backlog',
        stageId: 'st-1',
        actionHolderUserIds: ['u1', 'u-fired', 'u1'],
        refs: REFS,
      }),
    ).toEqual({
      mode: 'single',
      required: 1,
      pressed: 0,
      total: 1,
      label: null,
      members: [{ user: REFS.get('u1')!, state: 'waiting' }],
    });

    expect(
      buildTaskAwaiting({
        systemState: 'backlog',
        stageId: 'st-1',
        actionHolderUserIds: ['u1', 'u2'],
        refs: REFS,
      }),
    ).toEqual({
      mode: 'any',
      required: 1,
      pressed: 0,
      total: 2,
      label: null,
      members: [
        { user: REFS.get('u1')!, state: 'waiting' },
        { user: REFS.get('u2')!, state: 'waiting' },
      ],
    });
  });

  it('открытый PressRound в режиме sequential отмечает первого не-нажавшего waiting, остальных queued', () => {
    const res = buildTaskAwaiting({
      systemState: 'in_progress',
      stageId: 'st-2',
      actionHolderUserIds: ['u2'],
      pressRound: {
        stageId: 'st-2',
        transitionName: 'Согласовать',
        order: 'sequential',
        quorum: { kind: 'all' },
        entries: [
          { userId: 'u1', order: 0, state: 'pressed' },
          { userId: 'u2', order: 1, state: 'waiting' },
          { userId: 'u3', order: 2, state: 'waiting' },
        ],
      },
      refs: REFS,
    });
    expect(res).toEqual({
      mode: 'sequential',
      required: 3,
      pressed: 1,
      total: 3,
      label: 'Согласовать',
      members: [
        { user: REFS.get('u1')!, state: 'pressed' },
        { user: REFS.get('u2')!, state: 'waiting' },
        { user: REFS.get('u3')!, state: 'queued' },
      ],
    });
  });

  it('открытый PressRound в режиме count корректно ограничивает required и игнорирует excluded', () => {
    const res = buildTaskAwaiting({
      systemState: 'in_progress',
      stageId: 'st-2',
      actionHolderUserIds: [],
      pressRound: {
        stageId: 'st-2',
        transitionName: 'Утвердить',
        order: 'parallel',
        quorum: { kind: 'count', min: 2 },
        entries: [
          { userId: 'u1', order: 0, state: 'pressed' },
          { userId: 'u2', order: 1, state: 'waiting' },
          { userId: 'u3', order: 2, state: 'excluded' },
        ],
      },
      refs: REFS,
    });
    expect(res).toMatchObject({
      mode: 'count',
      required: 2,
      pressed: 1,
      total: 2,
      label: 'Утвердить',
    });
  });

  it('PressRound с 0 живых/активных записей не возвращает total: 0, а откатывается на actionHolders или null', () => {
    expect(
      buildTaskAwaiting({
        systemState: 'in_progress',
        stageId: 'st-2',
        actionHolderUserIds: ['u2'],
        pressRound: {
          stageId: 'st-2',
          transitionName: 'Согласовать',
          order: 'parallel',
          quorum: { kind: 'all' },
          entries: [{ userId: 'u-fired', order: 0, state: 'waiting' }],
        },
        refs: REFS,
      }),
    ).toMatchObject({
      mode: 'single',
      total: 1,
      members: [{ user: REFS.get('u2')!, state: 'waiting' }],
    });

    expect(
      buildTaskAwaiting({
        systemState: 'in_progress',
        stageId: 'st-2',
        actionHolderUserIds: [],
        pressRound: {
          stageId: 'st-2',
          transitionName: 'Согласовать',
          order: 'parallel',
          quorum: { kind: 'all' },
          entries: [{ userId: 'u1', order: 0, state: 'excluded' }],
        },
        refs: REFS,
      }),
    ).toBeNull();
  });
});
