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

  it('уведомляет канцелярию при переходе исходящего на стадию «На регистрации» по коду стадии', async () => {
    const { writer, handler } = makeHandler();
    await handler.handle(
      makeEvent('ev-1', CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED, 'u-dir', 'l-1', {
        letterId: 'l-1',
        toStageCode: 'on_registration',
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

    const letterUuid = '11111111-1111-4111-8111-111111111111';
    const u1 = '22222222-2222-4222-8222-222222222222';
    const u2 = '33333333-3333-4333-8333-333333333333';
    const uAuthor = '44444444-4444-4444-8444-444444444444';

    await handler.handle(
      makeEvent('ev-4', CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED, uAuthor, letterUuid, {
        letterId: letterUuid,
        regNumber: null,
        subject: 'Исходящее',
        audience: [uAuthor, u1, u2],
        broadcast: false,
        participantIds: [u1, u2],
        transitionName: 'Согласовать',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      [u1, u2],
      expect.objectContaining({
        kind: 'action.press',
        letterId: letterUuid,
        subjectTitle: 'Исходящее',
      }),
    );

    // Broadcast-раунд («Все сотрудники») не шлёт персональных уведомлений (анти-спам).
    const callsBeforeBroadcast = writer.writeToUsers.mock.calls.length;
    await handler.handle(
      makeEvent('ev-4b', CORRESPONDENCE_EVENTS.LETTER_PRESS_STARTED, uAuthor, letterUuid, {
        letterId: letterUuid,
        regNumber: 'Вх-2026/1',
        subject: 'Объявление',
        audience: [uAuthor],
        broadcast: true,
        participantIds: [u1],
        transitionName: 'Ознакомлен',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenCalledTimes(callsBeforeBroadcast);

    await handler.handle(
      makeEvent('ev-5', CORRESPONDENCE_EVENTS.LETTER_PRESS_RETURNED, u1, letterUuid, {
        letterId: letterUuid,
        regNumber: null,
        subject: 'Исходящее',
        audience: [uAuthor, u1],
        transitionName: 'Согласовать',
        broadcast: false,
        userIds: [uAuthor],
        reason: 'Уточнить сумму',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      [uAuthor],
      expect.objectContaining({
        kind: 'task.press_returned',
        letterId: letterUuid,
        subjectTitle: 'Исходящее',
      }),
    );
  });

  it('добавление участников письма (#440): observer → letter.observer_added, task → тишина', async () => {
    const { writer, handler } = makeHandler();

    await handler.handle(
      makeEvent('ev-6', CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED, 'u-actor', 'l-1', {
        letterId: 'l-1',
        role: 'observer',
        added: ['u-obs-1', 'u-obs-2'],
        regNumber: 'Вх-2026/10',
        subject: 'Согласование сметы',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenCalledTimes(1);
    expect(writer.writeToUsers).toHaveBeenLastCalledWith(
      expect.anything(),
      ['u-obs-1', 'u-obs-2'],
      {
        kind: 'letter.observer_added',
        letterId: 'l-1',
        subjectTitle: 'Согласование сметы',
        preview: 'Вас добавили наблюдателем к письму',
      },
    );

    // Производная роль `task` не шлёт уведомление о добавлении наблюдателя.
    await handler.handle(
      makeEvent('ev-7', CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED, 'u-actor', 'l-1', {
        letterId: 'l-1',
        role: 'task',
        added: ['u-exec'],
        regNumber: 'Вх-2026/10',
        subject: 'Согласование сметы',
      }),
    );
    expect(writer.writeToUsers).toHaveBeenCalledTimes(1);
  });

  it('BIZ-07: уведомляет адресата письма при блокировке автоперехода коллективного сбора', async () => {
    const { writer, handler } = makeHandler();
    const letterUuid = '11111111-1111-4111-8111-111111111111';
    const addresseeUuid = '22222222-2222-4222-8222-222222222222';
    const actorUuid = '33333333-3333-4333-8333-333333333333';

    await handler.handle(
      makeEvent(
        'ev-8',
        CORRESPONDENCE_EVENTS.LETTER_PRESS_COMPLETION_BLOCKED,
        actorUuid,
        letterUuid,
        {
          letterId: letterUuid,
          regNumber: 'Вх-2026/55',
          subject: 'Смета',
          audience: [addresseeUuid, actorUuid],
          transitionName: 'Согласовать',
          addresseeId: addresseeUuid,
        },
      ),
    );

    expect(writer.writeToUsers).toHaveBeenCalledWith(
      expect.anything(),
      expect.arrayContaining([addresseeUuid]),
      expect.objectContaining({
        kind: 'step_notice',
        letterId: letterUuid,
        subjectTitle: 'Смета',
      }),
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
    const notifications = { shouldDeliver: vi.fn().mockResolvedValue(false) };
    const writer = new LetterNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      membership as never,
      notifications as never,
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
    // При активном DND (`shouldDeliver` = false) событие доставки уходит с `silent: true` (BIZ-07), чтение через `tx`.
    expect(notifications.shouldDeliver).toHaveBeenCalledWith(
      'u-2',
      'normal',
      undefined,
      { kind: 'step_notice', sourceType: 'letter' },
      expect.anything(),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      'notification.dispatch_requested',
      expect.objectContaining({
        snapshot: expect.objectContaining({ userId: 'u-2', silent: true }),
      }),
      expect.anything(),
    );

    // При выключенном флаге notifications — ничего не пишем.
    featureFlags.isEnabled.mockResolvedValueOnce(false);
    await writer.writeToUsers(
      makeEvent('ev-11', CORRESPONDENCE_EVENTS.LETTER_SENT, 'u-1', 'l-1', {}),
      ['u-2'],
      { kind: 'step_notice', letterId: 'l-1', preview: 'Текст' },
    );
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);

    // С `letterVisibility` исключённые из закрытого проекта получатели отсекаются до записи (#2038).
    const gatedWriter = new LetterNotificationWriter(
      repo as never,
      txRunner as never,
      eventBus as never,
      featureFlags as never,
      { ...membership, effectivePermissions: vi.fn().mockResolvedValue([]) } as never,
      notifications as never,
      { visibleViewerIdsForLetter: vi.fn().mockResolvedValue(new Set<string>()) } as never,
    );
    await gatedWriter.writeToUsers(
      makeEvent('ev-12', CORRESPONDENCE_EVENTS.LETTER_SENT, 'u-1', 'l-1', {}),
      ['u-outsider'],
      { kind: 'step_notice', letterId: 'l-1', preview: 'Секрет' },
    );
    expect(repo.createFromEvent).toHaveBeenCalledTimes(1);
  });
});
