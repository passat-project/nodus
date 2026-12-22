import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, DIRECTORY_EVENTS } from '@nodus/contracts';

import {
  LetterRoleAccessChatHandler,
  LetterStageChangedChatHandler,
  LetterUpdatedChatHandler,
} from './letter-chat.handlers.js';

/** Unit-тесты синхронизации состава чата письма при смене ролей и прав (SEC-05, SEC-18). */
describe('Letter chat security handlers (SEC-05, SEC-18)', () => {
  it('LetterUpdatedChatHandler пересинхронизирует состав беседы при смене исполнителя/адресата', async () => {
    const chat = { sync: vi.fn(), touch: vi.fn() };
    const flags = { isEnabled: vi.fn(async () => true) };
    const handler = new LetterUpdatedChatHandler(chat as never, flags as never);

    await handler.handle({
      id: 'e1',
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      actorId: 'u-admin',
      createdAt: new Date().toISOString(),
      payload: {
        letterId: 'l1',
        changes: [{ field: 'executorId', from: 'u-old', to: 'u-new' }],
      },
    } as never);

    expect(chat.sync).toHaveBeenCalledWith('l1', 'u-admin');
    expect(chat.touch).not.toHaveBeenCalled();
  });

  it('LetterRoleAccessChatHandler пересинхронизирует беседы писем затронутых пользователей', async () => {
    const chat = { syncForUsers: vi.fn() };
    const flags = { isEnabled: vi.fn(async () => true) };
    const handler = new LetterRoleAccessChatHandler(chat as never, flags as never);

    await handler.handle({
      id: 'e2',
      type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      actorId: 'u-admin',
      createdAt: new Date().toISOString(),
      payload: { roleId: 'r1', reason: 'membership', userIds: ['u-clerk'] },
    } as never);

    expect(chat.syncForUsers).toHaveBeenCalledWith(['u-clerk'], 'u-admin');
  });

  it('LetterUpdatedChatHandler реагирует на regNumber/responseDeadline/counterpartyId, а stageChanged пересинхронизирует состав с touchIfUnchanged=true (#1585, #1711)', async () => {
    const chat = { sync: vi.fn(), syncEntityState: vi.fn(), touch: vi.fn() };
    const flags = { isEnabled: vi.fn(async () => true) };
    const updatedHandler = new LetterUpdatedChatHandler(chat as never, flags as never);
    const stageHandler = new LetterStageChangedChatHandler(chat as never, flags as never);

    await updatedHandler.handle({
      id: 'e3',
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      actorId: 'u-admin',
      createdAt: new Date().toISOString(),
      payload: {
        letterId: 'l1',
        changes: [
          { field: 'regNumber', from: null, to: '01-12/45' },
          { field: 'counterpartyId', from: 'cp-1', to: 'cp-2' },
        ],
      },
    } as never);
    expect(chat.touch).toHaveBeenCalledWith('l1', 'u-admin');

    await stageHandler.handle({
      id: 'e4',
      type: CORRESPONDENCE_EVENTS.LETTER_STAGE_CHANGED,
      actorId: 'u-admin',
      createdAt: new Date().toISOString(),
      payload: { letterId: 'l1' },
    } as never);
    expect(chat.sync).toHaveBeenCalledWith('l1', 'u-admin', { touchIfUnchanged: true });
  });
});
