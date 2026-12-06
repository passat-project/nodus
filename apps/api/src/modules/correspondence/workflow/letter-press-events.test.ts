import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS } from '@nodus/contracts';

import { LetterPressEvents } from './letter-press-events.js';

/**
 * События сбора письма (#463): прогресс карточки, сдача, возврат, блокировка
 * кворума и старт раунда — адресаты (круг письма + участники раунда),
 * анти-спам «Все сотрудники» и обрезка текста результата.
 */

const LETTER = '46300000-0000-4000-8000-000000000201';
const REGISTRAR = '46300000-0000-4000-8000-000000000202';
const ADDRESSEE = '46300000-0000-4000-8000-000000000203';
const RESOLVER = '46300000-0000-4000-8000-000000000204';
const READER = '46300000-0000-4000-8000-000000000205';

const RECORD = {
  id: LETTER,
  stageId: 's1',
  workflowId: 'wf1',
  typeId: 'type1',
  projectId: null,
  creatorId: REGISTRAR,
  systemState: 'active',
};

function setup() {
  const letters = {
    findDetailById: vi.fn(async () => ({
      id: LETTER,
      regNumber: 'Вх-2026/118',
      subject: 'О согласовании',
      createdBy: REGISTRAR,
      registrarId: REGISTRAR,
      addresseeId: ADDRESSEE,
      executorId: null,
      resolverId: RESOLVER,
    })),
    participants: vi.fn(async () => [{ userId: READER, role: 'reader' }]),
  };
  // Шина пишет только в журнал теста: payload-ы читаются из `emitted`.
  const emitted: {
    type: string;
    payload: Record<string, unknown>;
    meta: Record<string, unknown>;
  }[] = [];
  const eventBus = {
    emit: vi.fn(async (...args: unknown[]) => {
      emitted.push({
        type: String(args[1]),
        payload: args[2] as Record<string, unknown>,
        meta: args[3] as Record<string, unknown>,
      });
    }),
  };
  const events = new LetterPressEvents(letters as never, eventBus as never);
  return { events, letters, eventBus, emitted };
}

const ROUND = { entries: [{ userId: READER }, { userId: RESOLVER }] };

describe('LetterPressEvents (#463)', () => {
  it('прогресс: событие письма с полем «press» и адресатами круга и раунда', async () => {
    const { events, emitted } = setup();
    await events.updated({} as never, RECORD, READER, ROUND, {
      sources: [{ kind: 'role', roles: ['reader'] }],
    });
    expect(emitted[0]!.type).toBe(CORRESPONDENCE_EVENTS.LETTER_PRESS_UPDATED);
    expect(emitted[0]!.payload).toEqual({
      letterId: LETTER,
      regNumber: 'Вх-2026/118',
      audience: [REGISTRAR, ADDRESSEE, RESOLVER, READER],
      fields: ['press'],
    });
    expect(emitted[0]!.meta).toEqual({
      actorId: READER,
      aggregateType: 'letter',
      aggregateId: LETTER,
    });
  });

  it('прогресс «Все сотрудники» — broadcast: участники раунда в адресаты не идут', async () => {
    const { events, emitted } = setup();
    await events.updated(
      {} as never,
      RECORD,
      READER,
      { entries: [{ userId: 'extra' }] },
      {
        sources: [{ kind: 'all_employees' }],
      },
    );
    expect(emitted[0]!.payload.audience).toEqual([REGISTRAR, ADDRESSEE, RESOLVER, READER]);
  });

  it('сдача отметки: текст обрезан до 500, прогресс — в payload', async () => {
    const { events, emitted } = setup();
    await events.submitted(
      {} as never,
      RECORD,
      READER,
      'Ознакомлен',
      {
        text: 'я'.repeat(600),
        messageIds: [],
        attachmentIds: [],
        fileCount: 0,
        minutes: null,
        date: null,
      },
      1,
      2,
    );
    expect(emitted[0]!.type).toBe(CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED);
    expect(emitted[0]!.payload.subject).toBe('О согласовании');
    expect((emitted[0]!.payload.result as { text: string }).text).toHaveLength(500);
    expect((emitted[0]!.payload.result as { minutes: number | null }).minutes).toBeNull();
    expect(emitted[0]!.payload.pressed).toBe(1);
    expect(emitted[0]!.payload.total).toBe(2);
    expect(emitted[0]!.payload.broadcast).toBe(false);
  });

  it('возврат: адресное уведомление каждому возвращённому', async () => {
    const { events, emitted } = setup();
    await events.returned(
      {} as never,
      RECORD,
      RESOLVER,
      { ...ROUND, transitionName: 'Ознакомлен' },
      [READER],
      'Перечитайте пункт 2',
      true,
    );
    expect(emitted[0]!.type).toBe(CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED);
    expect(emitted[0]!.payload.userIds).toEqual([READER]);
    expect(emitted[0]!.payload.reason).toBe('Перечитайте пункт 2');
    expect(emitted[0]!.payload.broadcast).toBe(true);
    expect(emitted[0]!.payload.audience).toContain(READER);
  });

  it('кворум с непройденными проверками: причины — расписавшему', async () => {
    const { events, emitted } = setup();
    await events.completionBlocked({} as never, RECORD, null, { transitionName: 'Ознакомлен' }, [
      'Не заполнены обязательные поля',
    ]);
    expect(emitted[0]!.type).toBe(CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED);
    expect(emitted[0]!.payload.audience).toEqual([RESOLVER]);
    expect(emitted[0]!.payload.reasons).toEqual(['Не заполнены обязательные поля']);
  });

  it('старт раунда: участникам и кругу письма', async () => {
    const { events, emitted } = setup();
    await events.started({} as never, RECORD, {
      transitionName: 'Ознакомлен',
      participantIds: ['extra'],
      broadcast: false,
      actorId: RESOLVER,
    });
    expect(emitted[0]!.type).toBe(CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED);
    expect(emitted[0]!.payload.participantIds).toEqual(['extra']);
    expect(emitted[0]!.payload.audience).toEqual([REGISTRAR, ADDRESSEE, RESOLVER, READER, 'extra']);
  });
});
