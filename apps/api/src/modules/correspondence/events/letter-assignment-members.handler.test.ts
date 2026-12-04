import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { LetterAssignmentMembersRunner } from './letter-assignment-members.handler.js';

/**
 * Круг письма по поручениям (#463): события задач пересобирают роль `task`
 * в `letter_participants` через порт «задачи, созданные из записи» (I3);
 * источник-не письмо — ничего не делает; повтор идемпотентен.
 */

const LETTER = '46300000-0000-4000-8000-000000000301';
const TASK = '46300000-0000-4000-8000-000000000302';
const ASSIGNEE = '46300000-0000-4000-8000-000000000303';
const CREATOR = '46300000-0000-4000-8000-000000000304';

function event(payload: Record<string, unknown> = {}): DomainEvent<Record<string, unknown>> {
  return {
    type: TASK_EVENTS.ASSIGNED,
    payload: {
      taskId: TASK,
      number: 12,
      audience: [],
      title: 'Поручение',
      assigneeId: ASSIGNEE,
      previousAssigneeId: null,
      projectId: null,
      ...payload,
    },
    actorId: CREATOR,
  } as unknown as DomainEvent<Record<string, unknown>>;
}

function setup(origin: { kind: string; id: string } | null = { kind: 'letter', id: LETTER }) {
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => Promise<void>) => fn({})) };
  const origins = {
    originOf: vi.fn(async () => origin),
    participantsOfCreated: vi.fn(async () => [CREATOR, ASSIGNEE]),
  };
  const letters = {
    lock: vi.fn(async () => void 0),
    replaceParticipants: vi.fn(async () => ({ added: [ASSIGNEE], removed: [] as string[] })),
  };
  const events = { emit: vi.fn(async () => void 0) };
  // Открытый раунд сбора письма (#434): добавленный входит отметкой «ждём».
  const press = { syncAdded: vi.fn(async () => void 0) };
  const runner = new LetterAssignmentMembersRunner(
    txRunner as never,
    origins as never,
    letters as never,
    events as never,
    press as never,
  );
  return { runner, txRunner, origins, letters, events, press };
}

describe('LetterAssignmentMembersRunner (#463)', () => {
  it('поручение из письма пересобирает роль task кругом его людей', async () => {
    const kit = setup();
    await kit.runner.run(event());
    expect(kit.origins.originOf).toHaveBeenCalledWith(TASK, {});
    expect(kit.letters.lock).toHaveBeenCalledWith({}, LETTER);
    expect(kit.origins.participantsOfCreated).toHaveBeenCalledWith(
      { kind: 'letter', id: LETTER },
      {},
    );
    expect(kit.letters.replaceParticipants).toHaveBeenCalledWith({}, LETTER, 'task', [
      CREATOR,
      ASSIGNEE,
    ]);
    expect(kit.events.emit).toHaveBeenCalledWith(
      {},
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      { letterId: LETTER, added: [ASSIGNEE], removed: [] },
      { actorId: CREATOR, aggregateType: 'letter', aggregateId: LETTER },
    );
    // Открытый раунд сбора (#434): добавленный человек — отметкой «ждём».
    expect(kit.press.syncAdded).toHaveBeenCalledWith({}, 'letter', LETTER, ASSIGNEE);
  });

  it('источник-задача — письма не касается', async () => {
    const kit = setup({ kind: 'task', id: 'other' });
    await kit.runner.run(event());
    expect(kit.origins.participantsOfCreated).not.toHaveBeenCalled();
    expect(kit.letters.replaceParticipants).not.toHaveBeenCalled();
    expect(kit.events.emit).not.toHaveBeenCalled();
  });

  it('задачи без происхождения — ничего не делаем', async () => {
    const kit = setup(null);
    await kit.runner.run(event());
    expect(kit.letters.replaceParticipants).not.toHaveBeenCalled();
    expect(kit.events.emit).not.toHaveBeenCalled();
  });

  it('состав не изменился — событие не эмитится (идемпотентно)', async () => {
    const kit = setup();
    kit.letters.replaceParticipants.mockResolvedValueOnce({ added: [], removed: [] });
    await kit.runner.run(event());
    expect(kit.events.emit).not.toHaveBeenCalled();
    expect(kit.press.syncAdded).not.toHaveBeenCalled();
  });

  it('битый payload — ранний выход без транзакции', async () => {
    const kit = setup();
    await kit.runner.run({ type: TASK_EVENTS.CREATED, payload: {} } as never);
    expect(kit.txRunner.run).not.toHaveBeenCalled();
  });
});
