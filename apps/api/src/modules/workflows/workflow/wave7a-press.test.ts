import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { buildPressClosingForm } from '../press/press-closing.helpers.js';
import { PressMaintenanceJob } from '../press/press-maintenance.job.js';
import { PressRoundsService } from '../press/press-rounds.service.js';
import { PressRosterService } from '../press/press-roster.service.js';
import { UserDeactivatedPressHandler } from '../press/user-deactivated-press.handler.js';
import { WorkflowPublishedPressHandler } from '../press/workflow-published-press.handler.js';
import { checkFormInput } from './transition-form.js';

const TX = {} as TransactionClient;
const S1 = '00000000-0000-4000-8000-000000000011';
const S2 = '00000000-0000-4000-8000-000000000012';
const S3 = '00000000-0000-4000-8000-000000000013';
const T1 = '00000000-0000-4000-8000-000000000021';
const U1 = '00000000-0000-4000-8000-000000000031';
const U2 = '00000000-0000-4000-8000-000000000032';

/** Регрессионные тесты Волны 7A: коллективное нажатие press (W6-06, W6-16, W6-18, W6-19). */
describe('Волна 7A: сбор отметок press (W6-06, W6-16, W6-18, W6-19)', () => {
  it('W6-06 и W6-16: проверка pressReturnUserIds, seeded-видимость и buildPressClosingForm', async () => {
    expect(checkFormInput([], { pressReturnUserIds: [U1] }).unexpected).toContain(
      'pressReturnUserIds',
    );
    const closing = buildPressClosingForm(
      { enabled: true, sections: [{ kind: 'confirm_actor' }] },
      {
        result: {
          text: '',
          messageIds: [],
          attachmentIds: [],
          fileCount: 0,
          minutes: null,
          date: null,
        },
        input: { confirmActor: { method: 'paper' } },
      },
    );
    expect(closing.result).toBeUndefined();
    expect(closing.confirmActor).toEqual({ method: 'paper' });

    const pressRounds = new PressRoundsService(
      {
        findOpenRound: vi.fn(async () => null),
        findLatestCompletedRound: vi.fn(async () => ({
          id: 'r1',
          stageId: S1,
          transitionId: T1,
          entries: [
            {
              userId: U1,
              order: 0,
              state: 'pressed',
              pressedAt: new Date(),
              input: null,
              result: null,
              timeEntryId: null,
            },
            {
              userId: U2,
              order: 1,
              state: 'pressed',
              pressedAt: new Date(),
              input: null,
              result: null,
              timeEntryId: null,
            },
          ],
        })),
        createRound: vi.fn(),
        nextCycle: vi.fn(async () => 2),
      } as never,
      { resolve: vi.fn(async () => [{ userId: U2, order: 0 }]) } as never,
      {
        get: () => ({
          lockForPress: vi.fn(async () => ({
            id: S3,
            stageId: S1,
            workflowId: S1,
            systemState: 'active',
          })),
          visibleOnly: vi.fn(async (_t: unknown, _r: unknown, ids: readonly string[]) =>
            ids.filter((id) => id !== U1),
          ),
          reasons: { excluded: 'x', returned: 'y' },
          events: { started: vi.fn() },
        }),
      } as never,
      {
        pressTransitionsForStage: vi.fn(async () => [
          {
            id: T1,
            name: 'Согл',
            sortOrder: 0,
            press: {
              sources: [{ kind: 'coexecutors' }],
              quorum: { kind: 'all' },
              order: 'parallel',
              excludeAuthor: false,
            },
            form: { enabled: false, sections: [] },
          },
        ]),
      } as never,
      { filterActiveUserIds: vi.fn(async (ids: readonly string[]) => [...ids]) } as never,
    );
    await expect(
      pressRounds.ensureForStage(TX, 'task', S3, { returnUserIds: [U1] }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('W6-18 и W6-19: syncRemoved не закрывает раунд на паузе; осиротевший раунд отменяется', async () => {
    const completeRound = vi.fn();
    const roster = new PressRosterService(
      {
        findOpenRound: vi.fn(async () => ({
          id: 'r1',
          stageId: S1,
          transitionId: T1,
          transitionName: 'С',
          config: {
            sources: [{ kind: 'coexecutors' }],
            quorum: { kind: 'all' },
            order: 'parallel',
            excludeAuthor: false,
          },
          form: { enabled: false, sections: [] },
          entries: [
            { id: 'e1', userId: U1, state: 'pressed', pressedAt: new Date(), order: 0 },
            { id: 'e2', userId: U2, state: 'waiting', pressedAt: null, order: 1 },
          ],
        })),
        updateEntry: vi.fn(),
        completeRound,
      } as never,
      { resolve: vi.fn(async () => [{ userId: U1, order: 0 }]) } as never,
      {
        get: () => ({
          record: vi.fn(async () => ({ id: S3, stageId: S2, systemState: 'paused' })),
          events: { updated: vi.fn(), completionBlocked: vi.fn() },
          reasons: { gateLabels: {} },
        }),
      } as never,
      { write: vi.fn() } as never,
      { get: vi.fn() } as never,
    );
    await roster.syncRemoved(TX, 'task', S3, [U2], { id: U1, permissions: [] });
    expect(completeRound).not.toHaveBeenCalled();

    const cancelRound = vi.fn(async () => undefined);
    const deactivated = new UserDeactivatedPressHandler(
      { runRetryable: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) } as never,
      {
        findOpenRoundsForUser: vi.fn(async () => [
          { id: 'r-orphan', entityKind: 'letter', entityId: S3 },
        ]),
        cancelRound,
      } as never,
      {
        get: () => ({
          lockForPress: vi.fn(async () => {
            throw DomainException.notFound('gone');
          }),
        }),
      } as never,
      { write: vi.fn() } as never,
    );
    await deactivated.handle({ id: 'ev1', payload: { userId: U1 } } as never);
    expect(cancelRound).toHaveBeenCalledWith(expect.anything(), 'r-orphan', expect.any(Date));
  });

  it('W6-18 и W6-19: PressMaintenanceJob, очередь submittableTransitionIds и WorkflowPublishedPressHandler', async () => {
    const processUserDeactivated = vi.fn(async () => undefined);
    const processWorkflowPublished = vi.fn(async () => undefined);
    const job = new PressMaintenanceJob(
      {
        get: (token: unknown) =>
          token === UserDeactivatedPressHandler
            ? { processUserDeactivated }
            : { processWorkflowPublished },
      } as never,
      { setContext: vi.fn(), warn: vi.fn() } as never,
    );
    expect(job.isReady).toBe(false);
    await job.enqueueUserDeactivated(U1, 'e1');
    await job.enqueueWorkflowPublished(S1, 'task', 'e2');
    await job.run({ kind: 'user_deactivated', userId: U1 });
    await job.run({ kind: 'workflow_published', workflowId: S1, category: 'task' });
    expect(processUserDeactivated).toHaveBeenCalledWith(U1);
    expect(processWorkflowPublished).toHaveBeenCalledWith(S1, 'task');
    await job.onModuleDestroy();

    // Проверка isParticipantInOpenRound (завершённый раунд той же стадии) и sequential очереди.
    const rounds = new PressRoundsService(
      {
        findOpenRound: vi
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({
            id: 'r2',
            stageId: S1,
            transitionId: T1,
            config: {
              sources: [{ kind: 'coexecutors' }],
              quorum: { kind: 'all' },
              order: 'sequential',
              excludeAuthor: false,
            },
            entries: [
              { userId: U1, state: 'waiting', order: 0 },
              { userId: U2, state: 'waiting', order: 1 },
            ],
          }),
        findLatestCompletedRound: vi.fn(async () => ({
          id: 'r1',
          stageId: S1,
          entries: [{ userId: U1, state: 'pressed', order: 0 }],
        })),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expect(await rounds.isParticipantInOpenRound(TX, 'task', S3, U1, S1)).toBe(true);
    expect((await rounds.submittableTransitionIds(TX, 'task', S3, U2)).size).toBe(0);

    // WorkflowPublishedPressHandler пропускает NOT_FOUND без падения и умеет ставить в BullMQ.
    const enqueueWorkflowPublished = vi.fn(async () => undefined);
    const pubWithQueue = new WorkflowPublishedPressHandler(
      { runRetryable: vi.fn(async (fn: (tx: unknown) => unknown) => fn(TX)) } as never,
      { has: () => true, get: () => ({ liveIdsInStages: vi.fn(async () => [S3]) }) } as never,
      {
        ensureForStage: vi.fn(async () => {
          throw DomainException.notFound('gone');
        }),
      } as never,
      { pressStageIds: vi.fn(async () => [S1]) } as never,
      { isReady: true, enqueueWorkflowPublished } as never,
    );
    await pubWithQueue.handle({
      id: 'ev-pub',
      payload: { workflowId: S1, category: 'task' },
    } as never);
    expect(enqueueWorkflowPublished).toHaveBeenCalledWith(S1, 'task', 'ev-pub');
    await expect(pubWithQueue.processWorkflowPublished(S1, 'task')).resolves.toBeUndefined();
  });
});
