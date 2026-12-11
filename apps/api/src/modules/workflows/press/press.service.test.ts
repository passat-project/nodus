import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { PressService } from './press.service.js';

const USER = { id: 'u1', permissions: [] } as never;
const RECORD = {
  id: 't1',
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: 'creator',
  systemState: 'active',
};

const entry = (state: string, timeEntryId: string | null = null) => ({
  id: 'e1',
  roundId: 'r1',
  userId: 'u1',
  order: 0,
  state,
  pressedAt: null,
  input: null,
  result: null,
  timeEntryId,
  returnReason: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});
function setup(state = 'waiting', config = { quorum: { kind: 'all' }, order: 'parallel' }) {
  const round = {
    id: 'r1',
    entityKind: 'task',
    entityId: 't1',
    stageId: 's1',
    transitionId: 'tr1',
    transitionName: 'Ознакомлен',
    cycle: 1,
    config: { sources: [{ kind: 'coexecutors' }], excludeAuthor: true, ...config },
    form: {
      enabled: true,
      sections: [
        { kind: 'time', mode: 'if_empty' },
        { kind: 'result' },
        { kind: 'comment', label: 'Комментарий', required: false },
      ],
    },
    startedAt: new Date(),
    completedAt: null,
    cancelledAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    entries: [entry(state)],
  };
  const repo = {
    findOpenRound: vi.fn(async () => round),
    updateEntry: vi.fn(async (_tx, id, data) => ({ id, ...data })),
    completeRound: vi.fn(async () => ({ ...round, completedAt: new Date() })),
  };
  const view = { id: 'r1', pressed: 1, total: 1 } as never;
  const rounds = { viewForRecord: vi.fn(async () => view) };
  const host = {
    lockForPress: vi.fn(async () => RECORD),
    canManage: vi.fn(async () => false),
    submitEffects: vi.fn(
      async (_tx: unknown, _r: unknown, _u: unknown, input: { time?: unknown }) => ({
        timeEntryId: input.time ? 'time1' : null,
        fileCount: null as number | null,
      }),
    ),
    withdrawEffects: vi.fn(async () => void 0),
    events: {
      started: vi.fn(async () => void 0),
      updated: vi.fn(async () => void 0),
      submitted: vi.fn(async () => void 0),
      completionBlocked: vi.fn(async () => void 0),
    },
    reasons: { gateLabels: { time_logged: 'Не внесено затраченное время' } },
  };
  const hosts = { get: vi.fn(() => host), has: vi.fn(() => true) };
  const records = { write: vi.fn(async () => void 0) };
  const engine = { execute: vi.fn(async () => ({ stage: {}, recordId: 'rec' })) };
  const reader = { checkPressInput: vi.fn(() => ({ missing: [], unexpected: [] })) };
  const executeRawUnsafe = vi.fn(async () => void 0);
  const runTx = (fn: (tx: unknown) => unknown) => fn({ $executeRawUnsafe: executeRawUnsafe });
  const runRetryable = vi.fn(runTx);
  const service = new PressService(
    { run: vi.fn(runTx), runRetryable } as never,
    repo as never,
    rounds as never,
    hosts as never,
    records as never,
    reader as never,
    { get: vi.fn(() => engine) } as never,
  );
  return {
    service,
    repo,
    rounds,
    host,
    records,
    engine,
    reader,
    round,
    executeRawUnsafe,
    runRetryable,
  };
}

describe('PressService (#434)', () => {
  it('сдача отметки без кворума пишет время и возвращает прогресс', async () => {
    const { service, host, repo, engine, round } = setup();
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [entry('waiting'), { ...entry('waiting'), id: 'e2', userId: 'u2', order: 1 }],
    });
    const result = await service.submit({ id: 'u1', permissions: [] } as never, 'task', 't1', {
      time: { minutes: 30, date: '2026-11-09' },
    });
    expect(host.submitEffects).toHaveBeenCalledTimes(1);
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ state: 'pressed', timeEntryId: 'time1' }),
    );
    expect(engine.execute).not.toHaveBeenCalled();
    expect(result).not.toBeNull();
  });

  it('последняя отметка выполняет переход с pressCompletion и без повторного времени', async () => {
    const { service, engine, repo } = setup();
    const result = await service.submit(USER, 'task', 't1', {});
    expect(repo.completeRound).toHaveBeenCalledTimes(1);
    expect(engine.execute).toHaveBeenCalledWith(
      expect.anything(),
      't1',
      'task',
      expect.objectContaining({ id: 'u1' }),
      { transitionId: 'tr1' },
      expect.objectContaining({ pressCompletion: true }),
    );
    expect(result).toBeNull();
  });

  it('кворум «любой»: первая отметка выполняет переход (#434)', async () => {
    const { service, engine } = setup('waiting', { quorum: { kind: 'any' }, order: 'parallel' });
    await service.submit(USER, 'task', 't1', {});
    expect(engine.execute).toHaveBeenCalledTimes(1);
  });

  it('кворум N: до N отметок перехода нет (#434)', async () => {
    const { service, engine, repo, round } = setup('waiting', {
      quorum: { kind: 'count', count: 2 },
      order: 'parallel',
    } as never);
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [entry('waiting'), { ...entry('waiting'), id: 'e2', userId: 'u2', order: 1 }],
    });
    await service.submit(USER, 'task', 't1', {});
    expect(engine.execute).not.toHaveBeenCalled();
  });

  it('кворум, но проверки не прошли: отметка и раунд сохранены, ответственный уведомлён (В1)', async () => {
    const { service, engine, repo, host } = setup();
    engine.execute.mockRejectedValueOnce(
      new DomainException(ErrorCode.WORKFLOW_TRANSITION_BLOCKED, 'gates', {
        reasons: [{ kind: 'time_logged' }],
      }),
    );
    const result = await service.submit(USER, 'task', 't1', {});
    expect(result).toBeNull();
    // Отметка и закрытие раунда не откатились: повторного сбора не будет.
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ state: 'pressed' }),
    );
    expect(repo.completeRound).toHaveBeenCalledTimes(1);
    expect(host.events.completionBlocked).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'u1',
      expect.anything(),
      ['Не внесено затраченное время'],
    );
  });

  it('отзыв нажатой отметки удаляет запись времени', async () => {
    const { service, host, repo } = setup('pressed');
    repo.findOpenRound.mockResolvedValue({
      ...(await repo.findOpenRound()),
      entries: [entry('pressed', 'time1')],
    });
    await service.withdraw(USER, 'task', 't1');
    expect(host.withdrawEffects).toHaveBeenCalledWith(
      expect.anything(),
      RECORD,
      expect.anything(),
      {
        timeEntryId: 'time1',
      },
    );
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ state: 'waiting', input: null, timeEntryId: null }),
    );
  });

  it('не участник раунда получает запрет', async () => {
    const { service, repo } = setup();
    repo.findOpenRound.mockResolvedValue({
      ...(await repo.findOpenRound()),
      entries: [entry('waiting')],
    });
    await expect(
      service.submit({ id: 'other', permissions: [] } as never, 'task', 't1', {}),
    ).rejects.toThrow();
  });

  it('пустое окно не затирает результат, сохранённый в карточке (#965)', async () => {
    const { service, repo, round } = setup();
    repo.findOpenRound.mockResolvedValue({
      ...round,
      entries: [
        {
          ...entry('waiting'),
          result: {
            text: 'Итог из карточки',
            messageIds: [],
            attachmentIds: [],
            fileCount: 0,
            minutes: null,
            date: null,
          } as never,
        },
      ],
    });
    await service.submit(USER, 'task', 't1', {});
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ result: expect.objectContaining({ text: 'Итог из карточки' }) }),
    );
  });

  it('сдача: вложения сообщений считает хост, журнал пишет отметку (#434)', async () => {
    const { service, repo, records, host } = setup();
    host.submitEffects.mockResolvedValueOnce({ timeEntryId: null, fileCount: 3 });
    await service.submit(USER, 'task', 't1', {
      result: { text: 'Итог', messageIds: ['m1', 'm2'] },
    });
    expect(repo.updateEntry).toHaveBeenCalledWith(
      expect.anything(),
      'e1',
      expect.objectContaining({ result: expect.objectContaining({ fileCount: 3 }) }),
    );
    expect(records.write).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recordKind: 'press', participantId: 'u1', entityKind: 'task' }),
    );
  });

  it('сдача отметки пишет событие блока чата для адресного раунда', async () => {
    const { service, host } = setup();
    await service.submit(USER, 'task', 't1', {});
    expect(host.events.submitted).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'u1',
      'Ознакомлен',
      expect.anything(),
      1,
      1,
    );
  });

  it('«Все сотрудники» — без событий блоков чата (анти-спам)', async () => {
    const { service, host, repo, round } = setup();
    repo.findOpenRound.mockResolvedValue({
      ...round,
      config: { ...round.config, sources: [{ kind: 'all_employees' }] },
    });
    await service.submit(USER, 'task', 't1', {});
    expect(host.events.submitted).not.toHaveBeenCalled();
  });

  it('deadlock в savepoint пробрасывается без ROLLBACK TO SAVEPOINT и повторяется через runRetryable (#1109)', async () => {
    const { service, engine, executeRawUnsafe, runRetryable } = setup();
    const deadlock = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    engine.execute
      .mockRejectedValueOnce(deadlock)
      .mockResolvedValueOnce({ stage: {}, recordId: 'rec' });
    // Эмулируем повтор в runRetryable при retryable-ошибке.
    runRetryable.mockImplementationOnce(async (fn: (tx: unknown) => unknown) => {
      try {
        return await fn({ $executeRawUnsafe: executeRawUnsafe });
      } catch (err) {
        expect(err).toBe(deadlock);
        return fn({ $executeRawUnsafe: executeRawUnsafe });
      }
    });
    await expect(service.submit(USER, 'task', 't1', {})).resolves.toBeNull();
    expect(executeRawUnsafe.mock.calls.map(([sql]: unknown[]) => sql)).not.toContain(
      'ROLLBACK TO SAVEPOINT press_completion',
    );
    expect(engine.execute).toHaveBeenCalledTimes(2);
  });
});
