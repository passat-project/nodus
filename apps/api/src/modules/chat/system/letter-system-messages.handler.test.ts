import { CORRESPONDENCE_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterSystemMessagesHandler } from './letter-system-messages.handler.js';

function makeEvent(
  type: string,
  payload: Record<string, unknown>,
  actorId: string | null = 'u-actor',
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-letter-1',
    type,
    payload: { letterId: 'letter-1', ...payload },
    actorId,
    aggregateType: 'letter',
    aggregateId: 'letter-1',
    createdAt: '2026-12-12T10:00:00.000Z',
  };
}

function setup() {
  const systemMessages = { post: vi.fn().mockResolvedValue(true) };
  const letterChat = { sync: vi.fn().mockResolvedValue('conv-letter-1') };
  const userProfiles = {
    findRefs: vi
      .fn()
      .mockResolvedValue([{ id: 'u2', displayName: 'Смирнова Ольга Ивановна', avatarUrl: null }]),
  };
  const registry = {
    definitions: vi.fn().mockResolvedValue([{ id: 'cf-2', name: 'Договор', type: 'text' }]),
  };
  const handler = new LetterSystemMessagesHandler(
    systemMessages as never,
    letterChat as never,
    userProfiles as never,
    undefined,
    registry as never,
  );
  return { handler, systemMessages };
}

describe('LetterSystemMessagesHandler (#733)', () => {
  it('пишет регистрацию, отправку, закрытие без регистрации и смену стадии без причины', async () => {
    const { handler, systemMessages } = setup();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_REGISTERED, {
        regNumber: 'Вх-2026/42',
        registrarId: 'u-actor',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'letter_lifecycle',
          action: 'registered',
          regNumber: 'Вх-2026/42',
        }),
      }),
    );

    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_SENT, { regNumber: 'Исх-2026/7' }));
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({ event: 'letter_lifecycle', action: 'sent' }),
      }),
    );

    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_CLOSED_UNREGISTERED, {}));
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'letter_lifecycle',
          action: 'closed_unregistered',
        }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, {
        cause: 'transition',
        recordId: 'r1',
        comment: 'Причина отмены',
        toStageName: 'Отменено',
      }),
    );
    for (const code of ['registered', 'sent', 'not_registered']) {
      await handler.handle(
        makeEvent(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, {
          cause: 'transition',
          toStageCode: code,
          toStageName: 'Стадия',
        }),
      );
    }
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, {
        cause: 'transition',
        transitionName: 'На резолюцию',
        fromStageName: 'Зарегистрировано',
        toStageName: 'На резолюции',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({ event: 'stage_changed', entity: 'letter' }),
      }),
    );
  });

  it('пишет действие, сборы (кроме broadcast), правки полей/атрибутов и ручных участников', async () => {
    const { handler, systemMessages } = setup();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_ACTION_PRESSED, {
        actionName: 'Напомнить',
        stageName: 'В работе',
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({ event: 'action_pressed', actionName: 'Напомнить' }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED, {
        transitionName: 'Согласовать',
        broadcast: true,
        result: { text: 'Ок', fileCount: 0, minutes: null },
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PRESS_SUBMITTED, {
        transitionName: 'Согласовать',
        broadcast: false,
        result: { text: 'Замечаний нет', fileCount: 0, minutes: null },
      }),
    );
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED, {
        transitionName: 'Согласовать',
        broadcast: false,
        reason: 'Исправить реквизиты',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledTimes(2);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        changes: [
          { field: 'subject', from: 'Старая тема', to: 'Новая тема' },
          { field: 'confidential', from: false, to: true },
          { field: 'cf.cf-2', from: null, to: '№12-П' },
        ],
      }),
    );
    expect(systemMessages.post).toHaveBeenLastCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'fields_changed',
          entity: 'letter',
          items: expect.arrayContaining([
            expect.objectContaining({ label: 'Договор', to: '№12-П' }),
          ]),
        }),
      }),
    );

    systemMessages.post.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED, {
        added: ['u2'],
        removed: [],
        role: 'task',
      }),
    );
    expect(systemMessages.post).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED, {
        added: ['u2'],
        removed: [],
        role: 'observer',
      }),
    );
    expect(systemMessages.post).toHaveBeenCalledWith(
      expect.objectContaining({
        block: expect.objectContaining({
          event: 'participants_changed',
          entity: 'letter',
          userNames: ['Ольга Смирнова'],
        }),
      }),
    );
  });
});
