import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterStageMover } from './letter-stage.mover.js';

const LETTER = '00000000-0000-4000-8000-000000000101';
const ACTOR = '00000000-0000-4000-8000-000000000001';
const PROJECT_A = '00000000-0000-4000-8000-000000000501';
const PROJECT_B = '00000000-0000-4000-8000-000000000502';
const FILE_1 = '00000000-0000-4000-8000-000000000601';

const target = {
  id: '00000000-0000-4000-8000-000000000202',
  code: 'registered',
  name: 'Зарегистрировано',
  systemState: 'active' as const,
  outcome: null,
};

function makeLetter() {
  return {
    id: LETTER,
    direction: 'incoming' as const,
    systemState: 'backlog' as const,
    registeredAt: null,
    regNumber: null,
    addresseeId: ACTOR,
    counterpartyId: '00000000-0000-4000-8000-000000000301',
    confidential: false,
    createdBy: ACTOR,
    signedById: null,
  } as never;
}

function setup() {
  const letters = {
    update: vi.fn(async () => void 0),
    fileIds: vi.fn(async () => [FILE_1]),
    attachments: vi.fn(async () => []),
  };
  const eventBus = { emit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => void 0) };
  const mover = new LetterStageMover(letters as never, eventBus as never);
  return { mover, letters, eventBus };
}

/** Юнит-тесты эмиссии `LETTER_UPDATED` при смене `projectId` и `confidential` на переходе стадии (#1709). */
describe('LetterStageMover: эмиссия LETTER_UPDATED при смене projectId и confidential (#1709)', () => {
  it('смена projectId на регистрации эмитит LETTER_UPDATED с changes и fileIds без поля confidential', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, makeLetter(), target, ACTOR, {
      transitionId: 'tr-1',
      cause: 'transition',
      fieldChanges: { projectId: { from: null, to: PROJECT_A } },
    });

    const updatedCall = eventBus.emit.mock.calls.find(
      (call) => call[1] === CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    );
    expect(updatedCall).toBeDefined();
    expect(updatedCall![2]).toEqual({
      letterId: LETTER,
      changes: [{ field: 'projectId', from: null, to: PROJECT_A }],
      fileIds: [FILE_1],
    });
    expect(updatedCall![2]).not.toHaveProperty('confidential');
  });

  it('неизменный projectId (from === to) не эмитит LETTER_UPDATED', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, makeLetter(), target, ACTOR, {
      transitionId: 'tr-1',
      cause: 'transition',
      fieldChanges: { projectId: { from: PROJECT_A, to: PROJECT_A } },
    });

    const updatedCalls = eventBus.emit.mock.calls.filter(
      (call) => call[1] === CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    );
    expect(updatedCalls).toHaveLength(0);
  });

  it('совместное изменение confidential и projectId эмитит оба изменения и fileIds', async () => {
    const { mover, eventBus } = setup();
    await mover.apply({} as never, makeLetter(), target, ACTOR, {
      transitionId: 'tr-1',
      cause: 'transition',
      fieldChanges: {
        confidential: { from: false, to: true },
        projectId: { from: PROJECT_A, to: PROJECT_B },
      },
    });

    const updatedCall = eventBus.emit.mock.calls.find(
      (call) => call[1] === CORRESPONDENCE_EVENTS.LETTER_UPDATED,
    );
    expect(updatedCall).toBeDefined();
    expect(updatedCall![2]).toEqual({
      letterId: LETTER,
      changes: [
        { field: 'confidential', from: false, to: true },
        { field: 'projectId', from: PROJECT_A, to: PROJECT_B },
      ],
      confidential: true,
      fileIds: [FILE_1],
    });
  });
});
