import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, type DomainEvent } from '@nodus/contracts';

import { LetterLifecycleNotifyHandler, LetterNotificationWriter } from './letter-events.handler.js';

/** Собирает минимальное доменное событие для unit-теста уведомлений. */
function makeEvent(
  id: string,
  type: string,
  actorId: string,
  aggregateId: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id,
    type,
    createdAt: new Date().toISOString(),
    actorId,
    aggregateType: 'letter',
    aggregateId,
    payload,
  };
}

describe('LetterLifecycleNotifyHandler (#464)', () => {
  function makeHandler() {
    const writer = {
      registrars: vi.fn().mockResolvedValue(['u-reg-1', 'u-reg-2']),
      writeToUsers: vi.fn().mockResolvedValue(undefined),
    };
    return {
      writer,
      handler: new LetterLifecycleNotifyHandler(writer as unknown as LetterNotificationWriter),
    };
  }

  it('уведомляет канцелярию при переходе исходящего на стадию «На регистрации»', async () => {
    const { writer, handler } = makeHandler();
    await handler.handle(
      makeEvent('ev-1', CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, 'u-dir', 'l-1', {
        letterId: 'l-1',
        toStageName: 'На регистрации',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenCalledWith(
      expect.anything(),
      ['u-reg-1', 'u-reg-2'],
      expect.objectContaining({ kind: 'step_notice', letterId: 'l-1' }),
    );
  });

  it('уведомляет расписавшего входящего о регистрации ответа Исх-…', async () => {
    const { writer, handler } = makeHandler();
    await handler.handle(
      makeEvent('ev-2', CORRESPONDENCE_EVENTS.LETTER_REGISTERED, 'u-reg', 'l-out', {
        letterId: 'l-out',
        direction: 'outgoing',
        regNumber: 'Исх-2026/12',
        replyToLetterId: 'l-in',
        replyToResolverId: 'u-resolver',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenCalledWith(
      expect.anything(),
      ['u-resolver'],
      expect.objectContaining({
        kind: 'step_notice',
        letterId: 'l-in',
        preview: 'Зарегистрирован ответ: Исх-2026/12',
      }),
    );
  });

  it('уведомляет автора об отправке, участников раунда о старте и возврате', async () => {
    const { writer, handler } = makeHandler();

    await handler.handle(
      makeEvent('ev-3', CORRESPONDENCE_EVENTS.LETTER_SENT, 'u-reg', 'l-out', {
        letterId: 'l-out',
        authorId: 'u-author',
        regNumber: 'Исх-2026/12',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      ['u-author'],
      expect.objectContaining({ preview: 'Письмо Исх-2026/12 отправлено' }),
    );

    await handler.handle(
      makeEvent('ev-4', CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED, 'u-author', 'l-out', {
        letterId: 'l-out',
        userIds: ['u-1', 'u-2'],
        transitionName: 'Согласовать',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      ['u-1', 'u-2'],
      expect.objectContaining({ kind: 'action.press' }),
    );

    await handler.handle(
      makeEvent('ev-5', CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED, 'u-1', 'l-out', {
        letterId: 'l-out',
        userIds: ['u-author'],
      }),
    );
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      ['u-author'],
      expect.objectContaining({ kind: 'task.press_returned' }),
    );
  });
});

describe('LetterNotificationWriter (#464)', () => {
  it('пишет уведомления, фильтрует самого актора и эмитит DISPATCH_REQUESTED', async () => {
    const repo = {
      createFromEvent: vi.fn().mockResolvedValue([
        {
          id: 'n-1',
          user_id: 'u-2',
          priority: 'normal',
          kind: 'step_notice',
          source_id: 'l-1',
          preview: 'Текст',
          seq: 5n,
        },
      ]),
    };
    const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
    const eventBus = { emit: vi.fn() };
    const featureFlags = { isEnabled: vi.fn().mockResolvedValue(true) };
    const membership = {
      holdersOf: vi.fn().mockResolvedValue([{ id: 'u-reg-1' }, { id: 'u-reg-2' }]),
    };
    const writer = new LetterNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      membership as never,
    );

    expect(await writer.registrars()).toEqual(['u-reg-1', 'u-reg-2']);

    await writer.writeToUsers(
      makeEvent('ev-10', CORRESPONDENCE_EVENTS.LETTER_SENT, 'u-1', 'l-1', {}),
      ['u-1', 'u-2', 'u-2'],
      { kind: 'step_notice', letterId: 'l-1', preview: 'Текст' },
    );
    expect(repo.createFromEvent).toHaveBeenCalledWith(
      [expect.objectContaining({ user_id: 'u-2', source_type: 'letter', source_id: 'l-1' })],
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledTimes(1);

    // При выключенном флаге notifications — ничего не пишем.
    featureFlags.isEnabled.mockResolvedValueOnce(false);
    await writer.writeToUsers(
      makeEvent('ev-11', CORRESPONDENCE_EVENTS.LETTER_SENT, 'u-1', 'l-1', {}),
      ['u-2'],
      { kind: 'step_notice', letterId: 'l-1', preview: 'Текст' },
    );
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
  });
});
