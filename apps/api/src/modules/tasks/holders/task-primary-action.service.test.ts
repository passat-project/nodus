import { describe, expect, it, vi } from 'vitest';
import type { AuthUser, TaskListItem, WorkflowAction, WorkflowTransition } from '@nodus/contracts';

import { selectPrimaryAction, TaskPrimaryActionService } from './task-primary-action.service.js';

/** Unit-тесты выбора главной кнопки-действия для карточки канбана (#438). */
describe('selectPrimaryAction (#438)', () => {
  const transition = (over: Partial<WorkflowTransition>): WorkflowTransition =>
    ({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Согласовать',
      toStageId: '22222222-2222-4222-8222-222222222222',
      toStageName: 'Согласовано',
      toStageColor: 'success',
      toStageState: 'active',
      toStageOutcome: null,
      display: 'button',
      intent: 'action',
      blockedBy: [],
      canOverride: false,
      form: null,
      ...over,
    }) as WorkflowTransition;

  const action = (over: Partial<WorkflowAction>): WorkflowAction =>
    ({
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Подтвердить получение',
      display: 'primary',
      intent: 'action',
      form: null,
      blockedBy: [],
      ...over,
    }) as WorkflowAction;

  it('отдаёт приоритет коллективной кнопке сбора, затем primary, затем незаблокированной', () => {
    const pressBtn = transition({
      id: '11111111-1111-4111-8111-111111111119',
      name: 'Ознакомлен',
    });
    expect(
      selectPrimaryAction(
        [transition({ display: 'primary' }), pressBtn],
        [],
        new Set([pressBtn.id]),
      ),
    ).toEqual({
      kind: 'press',
      id: pressBtn.id,
      name: 'Ознакомлен',
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore: true,
      toStageState: 'active',
      toStageOutcome: null,
    });

    const primaryBlocked = transition({
      id: '11111111-1111-4111-8111-111111111112',
      name: 'Завершить',
      display: 'primary',
      blockedBy: [{ kind: 'checklist_complete' } as never],
    });
    const secondary = transition({
      id: '11111111-1111-4111-8111-111111111113',
      name: 'На паузу',
      display: 'button',
    });
    const chosen = selectPrimaryAction([secondary, primaryBlocked], []);
    expect(chosen?.id).toBe(primaryBlocked.id);
    expect(chosen?.blocked).toBe(true);
    expect(chosen?.blockedReason).toBeTruthy();
  });

  it('игнорирует служебные кнопки и выбирает action с intent=action, если переходов нет', () => {
    const svcTransition = transition({ intent: 'service' });
    const svcAction = action({ id: '33333333-3333-4333-8333-333333333331', intent: 'service' });
    const actAction = action({
      id: '33333333-3333-4333-8333-333333333332',
      intent: 'action',
      form: { enabled: true, sections: [] } as never,
    });
    expect(selectPrimaryAction([svcTransition], [svcAction])).toBeNull();
    expect(selectPrimaryAction([svcTransition], [svcAction, actAction])).toEqual({
      kind: 'action',
      id: actAction.id,
      name: actAction.name,
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore: true,
    });
  });

  it('формирует читаемую причину блокировки для всех типов гейтов и предпочитает незаблокированную среди равных', () => {
    const reasons = [
      { kind: 'no_open_subtasks', count: 1 },
      { kind: 'fields_required', fields: ['deadline'] },
      { kind: 'time_logged' },
      { kind: 'result_present' },
      { kind: 'result_files' },
      { kind: 'records', title: 'Нет акта' },
      { kind: 'formula', title: 'Лимит часов' },
      { kind: 'decider_vacant' },
      { kind: 'unknown_kind' },
    ];
    for (const r of reasons) {
      const picked = selectPrimaryAction([transition({ blockedBy: [r as never] })], []);
      expect(picked?.blockedReason).toBeTruthy();
    }
    const blocked = transition({
      id: '11111111-1111-4111-8111-111111111121',
      blockedBy: [{ kind: 'time_logged' } as never],
    });
    const free = transition({ id: '11111111-1111-4111-8111-111111111122', blockedBy: [] });
    expect(selectPrimaryAction([blocked, free], [])?.id).toBe(free.id);
    expect(selectPrimaryAction([blocked, free], [])?.hasMore).toBe(true);
    expect(selectPrimaryAction([free], [])?.hasMore).toBe(false);
  });

  it('при activePress (даже если актор уже проголосовал) отдаёт kind=press с прогрессом и не падает в обычный transition (#1360)', () => {
    const pressBtn = transition({
      id: '11111111-1111-4111-8111-111111111199',
      name: 'Завершить',
      display: 'primary',
      toStageState: 'closed',
      toStageOutcome: 'success',
    });
    const pauseBtn = transition({
      id: '11111111-1111-4111-8111-111111111198',
      name: 'Отложить',
      display: 'button',
      toStageState: 'paused',
    });

    // Пользователь уже проголосовал: pressTransitionIds пуст, но activePress открыт.
    expect(
      selectPrimaryAction([pressBtn, pauseBtn], [], new Set(), {
        transitionId: pressBtn.id,
        transitionName: 'Завершить',
        pressed: 1,
        total: 3,
        canSubmit: false,
        myState: 'pressed',
      }),
    ).toEqual({
      kind: 'press',
      id: pressBtn.id,
      name: 'Завершить',
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore: true,
      toStageState: 'closed',
      toStageOutcome: 'success',
      press: {
        pressed: 1,
        total: 3,
        canSubmit: false,
        myState: 'pressed',
      },
    });

    // Если коллективный переход не попал в transitions (обычный соисполнитель после сдачи),
    // имя берётся из activePress, а hasMore точно считает оставшиеся кнопки.
    expect(
      selectPrimaryAction([pauseBtn], [], new Set(), {
        transitionId: pressBtn.id,
        transitionName: 'Завершить',
        pressed: 2,
        total: 3,
        canSubmit: false,
        myState: 'pressed',
      }),
    ).toEqual({
      kind: 'press',
      id: pressBtn.id,
      name: 'Завершить',
      needsForm: true,
      blocked: false,
      blockedReason: null,
      hasMore: true,
      press: {
        pressed: 2,
        total: 3,
        canSubmit: false,
        myState: 'pressed',
      },
    });

    expect(
      selectPrimaryAction([], [], new Set(), {
        transitionId: pressBtn.id,
        transitionName: 'Завершить',
        pressed: 1,
        total: 2,
        canSubmit: true,
        myState: 'waiting',
      })?.hasMore,
    ).toBe(false);
  });
});

/** Unit-тесты батч-пути `TaskPrimaryActionService.attach` без удержания транзакции (PERF-01). */
describe('TaskPrimaryActionService.attach (PERF-01)', () => {
  it('использует availableBundleBatch напрямую на Prisma без txRunner.run', async () => {
    const tId = '11111111-1111-4111-8111-111111111111';
    const availableBundleBatch = vi.fn(
      async () =>
        new Map([
          [
            'task-1',
            {
              transitions: [
                {
                  id: tId,
                  name: 'В работу',
                  toStageId: '22222222-2222-4222-8222-222222222222',
                  toStageName: 'В работе',
                  toStageColor: 'info',
                  toStageState: 'active',
                  toStageOutcome: null,
                  toStageOrder: 1,
                  display: 'primary',
                  intent: 'action',
                  validators: [],
                  blockedBy: [],
                  canOverride: false,
                  form: null,
                } as WorkflowTransition,
              ],
              actions: [],
              pressTransitionIds: new Set<string>(),
            },
          ],
        ]),
    );
    const prisma = { $marker: 'prisma' };
    const txRunner = {
      run: vi.fn(),
      read: vi.fn((fn: (db: unknown) => Promise<unknown>) => fn(prisma)),
    };
    const service = new TaskPrimaryActionService(
      txRunner as never,
      { availableBundleBatch } as never,
      {} as never,
    );
    const user: AuthUser = {
      id: 'user-1',
      email: 'u@nodus.by',
      displayName: 'Иван',
      permissions: [],
    } as unknown as AuthUser;
    const items = [{ id: 'task-1' } as TaskListItem, { id: 'task-2' } as TaskListItem];

    const out = await service.attach(user, items);

    expect(txRunner.run).not.toHaveBeenCalled();
    expect(availableBundleBatch).toHaveBeenCalledTimes(1);
    expect(availableBundleBatch).toHaveBeenCalledWith(prisma, ['task-1', 'task-2'], 'task', {
      id: 'user-1',
      permissions: [],
    });
    expect(out[0]?.primaryAction?.id).toBe(tId);
    expect(out[1]?.primaryAction).toBeNull();
  });

  it('пробрасывает activePress из availableBundleBatch в primaryAction (#1360)', async () => {
    const tId = '11111111-1111-4111-8111-111111111155';
    const availableBundleBatch = vi.fn(
      async () =>
        new Map([
          [
            'task-1',
            {
              transitions: [],
              actions: [],
              pressTransitionIds: new Set<string>(),
              activePress: {
                transitionId: tId,
                transitionName: 'Завершить',
                pressed: 1,
                total: 2,
                canSubmit: false,
                myState: 'pressed' as const,
              },
            },
          ],
        ]),
    );
    const txRunner = {
      run: vi.fn(),
      read: vi.fn((fn: (db: unknown) => Promise<unknown>) => fn({})),
    };
    const service = new TaskPrimaryActionService(
      txRunner as never,
      { availableBundleBatch } as never,
      {} as never,
    );
    const user = { id: 'u1', permissions: [] } as unknown as AuthUser;
    const out = await service.attach(user, [{ id: 'task-1' } as TaskListItem]);

    expect(out[0]?.primaryAction).toMatchObject({
      kind: 'press',
      id: tId,
      press: { pressed: 1, total: 2, canSubmit: false, myState: 'pressed' },
    });
  });
});
