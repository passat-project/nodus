import { describe, expect, it, vi } from 'vitest';
import {
  CHAT_EVENTS,
  CORRESPONDENCE_EVENTS,
  DIRECTORY_EVENTS,
  FILE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
} from '@nodus/contracts';

import { OfficeUserDeactivatedHandler } from './office-user-deactivated.handler.js';

/** Подписчик отзыва доступа/сессий/файлов (#356, #1709): drop открытых офисных сессий. */

function make(
  keys: string[] = ['file-1.v1', 'file-2.v1'],
  fileEntries: Array<{ userId: string; documentKey: string }> = [],
) {
  const sessions = {
    keysOf: vi.fn(async () => keys),
    clear: vi.fn(async () => undefined),
    sessionsOfFile: vi.fn(async () => fileEntries),
    clearFileSessions: vi.fn(async () => undefined),
  };
  const commands = {
    dropUser: vi.fn(async (): Promise<string> => 'dropped'),
  };
  const audit = { append: vi.fn(async () => undefined) };
  const logger = { setContext: vi.fn(), warn: vi.fn() };
  const handler = new OfficeUserDeactivatedHandler(
    sessions as never,
    commands as never,
    audit as never,
    logger as never,
  );
  return { handler, sessions, commands, audit, logger };
}

const EVENT = {
  type: 'directory.user.deactivated',
  payload: { userId: 'user-1' },
} as never;

describe('OfficeUserDeactivatedHandler (#356)', () => {
  it('разрывает все сессии пользователя и чистит реестр', async () => {
    const { handler, sessions, commands } = make();
    await handler.handle(EVENT);

    expect(commands.dropUser).toHaveBeenCalledWith('file-1.v1', 'user-1');
    expect(commands.dropUser).toHaveBeenCalledWith('file-2.v1', 'user-1');
    expect(sessions.clear).toHaveBeenCalledWith('user-1');
  });

  it('нет открытых сессий — ничего не делает', async () => {
    const { handler, sessions, commands } = make([]);
    await handler.handle(EVENT);

    expect(commands.dropUser).not.toHaveBeenCalled();
    expect(sessions.clear).not.toHaveBeenCalled();
  });

  it('сбой drop — бросает для повтора события и НЕ чистит реестр', async () => {
    const { handler, sessions, commands } = make();
    commands.dropUser.mockRejectedValueOnce(new Error('DS down'));

    await expect(handler.handle(EVENT)).rejects.toThrow(/drop failed/);
    expect(sessions.clear).not.toHaveBeenCalled();
  });

  it('постоянная ошибка аудируется и не мешает остальным ключам', async () => {
    const { handler, sessions, commands, audit } = make();
    commands.dropUser.mockResolvedValueOnce('permanent');

    await expect(handler.handle(EVENT)).resolves.toBeUndefined();
    expect(commands.dropUser).toHaveBeenCalledTimes(2);
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_drop_failed',
        entityId: 'user-1',
        details: { documentKey: 'file-1.v1' },
      }),
    );
    expect(sessions.clear).toHaveBeenCalledWith('user-1');
  });

  it('помечен critical=true и подписан на все 18 событий отзыва сессий, ролей, участия и удаления/очистки файлов (#1709, #2043)', () => {
    expect(OfficeUserDeactivatedHandler.critical).toBe(true);
    expect(OfficeUserDeactivatedHandler.eventTypes).toEqual([
      DIRECTORY_EVENTS.USER_DEACTIVATED,
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
      DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
      DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
      DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      CHAT_EVENTS.MEMBER_REMOVED,
      CHAT_EVENTS.CONVERSATION_DELETED,
      PROJECT_EVENTS.PARTICIPANTS_CHANGED,
      PROJECT_EVENTS.ROSTER_SYNCED,
      TASK_EVENTS.ASSIGNED,
      TASK_EVENTS.PARTICIPANTS_CHANGED,
      CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      CORRESPONDENCE_EVENTS.LETTER_DELETED,
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      FILE_EVENTS.TRASHED,
      FILE_EVENTS.PURGED,
      FILE_EVENTS.TEXT_PURGED,
    ]);
  });

  it('отзывает сессии при событиях пароля, сброса сессий и исключения из чата', async () => {
    const { handler, sessions, commands } = make(['doc-a']);
    for (const type of [
      DIRECTORY_EVENTS.USER_SESSIONS_REVOKED,
      DIRECTORY_EVENTS.USER_PASSWORD_RESET_ISSUED,
      DIRECTORY_EVENTS.USER_PASSWORD_CHANGED,
      CHAT_EVENTS.MEMBER_REMOVED,
    ]) {
      await handler.handle({ type, payload: { userId: 'u-2' } } as never);
    }

    expect(commands.dropUser).toHaveBeenCalledTimes(4);
    expect(commands.dropUser).toHaveBeenCalledWith('doc-a', 'u-2');
    expect(sessions.clear).toHaveBeenCalledTimes(4);

    // Событие без userId или неизвестного типа игнорируется.
    commands.dropUser.mockClear();
    await handler.handle({
      type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
      payload: { userId: 'u-2', revokeSessions: true },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(1);
    commands.dropUser.mockClear();
    await handler.handle({
      type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
      payload: { userId: 'u-2', revokeSessions: false },
    } as never);
    await handler.handle({ type: CHAT_EVENTS.MEMBER_REMOVED, payload: {} } as never);
    await handler.handle({ type: 'unknown.event', payload: { userId: 'u-2' } } as never);
    expect(commands.dropUser).not.toHaveBeenCalled();
  });

  it('ROLE_ACCESS_CHANGED, TASK_PARTICIPANTS_CHANGED и LETTER_PARTICIPANTS_CHANGED дедуплицируют пользователей', async () => {
    const { handler, sessions, commands } = make(['doc-1']);

    await handler.handle({
      type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      payload: { userIds: ['u-1', 'u-2', 'u-1'] },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledWith('doc-1', 'u-1');
    expect(commands.dropUser).toHaveBeenCalledWith('doc-1', 'u-2');
    expect(sessions.clear).toHaveBeenCalledTimes(2);

    commands.dropUser.mockClear();
    await handler.handle({
      type: TASK_EVENTS.PARTICIPANTS_CHANGED,
      payload: { removed: ['u-3', 'u-3'] },
    } as never);
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_PARTICIPANTS_CHANGED,
      payload: { removed: ['u-4'] },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(2);
    expect(commands.dropUser).toHaveBeenCalledWith('doc-1', 'u-3');
    expect(commands.dropUser).toHaveBeenCalledWith('doc-1', 'u-4');

    // Некорректные не-массивы не вызывают dropUser.
    commands.dropUser.mockClear();
    await handler.handle({
      type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      payload: { userIds: 'u-1' },
    } as never);
    expect(commands.dropUser).not.toHaveBeenCalled();
  });

  it('PROJECT_EVENTS.PARTICIPANTS_CHANGED обрабатывает changes(removed/role_changed) и reason=visibility', async () => {
    const { handler, commands, sessions } = make(['doc-p']);

    await handler.handle({
      type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
      payload: {
        changes: [
          { userId: 'u-keep', action: 'added' },
          { userId: 'u-del', action: 'removed' },
          { userId: 'u-role', action: 'role_changed' },
        ],
      },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(2);
    expect(commands.dropUser).toHaveBeenCalledWith('doc-p', 'u-del');
    expect(commands.dropUser).toHaveBeenCalledWith('doc-p', 'u-role');

    commands.dropUser.mockClear();
    await handler.handle({
      type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
      payload: { reason: 'visibility', changedUserIds: ['u-vis-1', 'u-vis-2'] },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledWith('doc-p', 'u-vis-1');
    expect(commands.dropUser).toHaveBeenCalledWith('doc-p', 'u-vis-2');

    // Другие причины без удалённых/пониженных участников сессии не трогают.
    commands.dropUser.mockClear();
    sessions.clear.mockClear();
    await handler.handle({
      type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
      payload: { reason: 'role', changedUserIds: ['u-1'] },
    } as never);
    expect(commands.dropUser).not.toHaveBeenCalled();
    expect(sessions.clear).not.toHaveBeenCalled();
  });

  it('FILE_EVENTS.TRASHED, PURGED и TEXT_PURGED разрывают все сессии файла, аудируют permanent и бросают при сбое', async () => {
    const { handler, sessions, commands, audit } = make(
      [],
      [
        { userId: 'u-1', documentKey: 'file-1.v1' },
        { userId: 'u-2', documentKey: 'file-1.v1' },
      ],
    );
    commands.dropUser.mockResolvedValueOnce('permanent').mockResolvedValueOnce('dropped');

    await handler.handle({ type: FILE_EVENTS.TRASHED, payload: { fileIds: ['file-1'] } } as never);
    expect(sessions.sessionsOfFile).toHaveBeenCalledWith('file-1');
    expect(commands.dropUser).toHaveBeenCalledWith('file-1.v1', 'u-1');
    expect(commands.dropUser).toHaveBeenCalledWith('file-1.v1', 'u-2');
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'files.office_drop_failed',
        entityType: 'file',
        entityId: 'file-1',
        details: { documentKey: 'file-1.v1', userId: 'u-1' },
      }),
    );
    expect(sessions.clearFileSessions).toHaveBeenCalledWith('file-1');

    // FILE_EVENTS.TEXT_PURGED также разрывает открытые сессии файла.
    commands.dropUser.mockClear();
    sessions.clearFileSessions.mockClear();
    await handler.handle({
      type: FILE_EVENTS.TEXT_PURGED,
      payload: { fileIds: ['file-1'] },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(2);
    expect(sessions.clearFileSessions).toHaveBeenCalledWith('file-1');

    // Сбой drop по файлу на PURGED пробрасывает ошибку и не чистит индекс file-sessions.
    sessions.clearFileSessions.mockClear();
    commands.dropUser.mockRejectedValueOnce(new Error('DS unavailable'));
    await expect(
      handler.handle({ type: FILE_EVENTS.PURGED, payload: { fileIds: ['file-1'] } } as never),
    ).rejects.toThrow(/file sessions drop failed/);
    expect(sessions.clearFileSessions).not.toHaveBeenCalled();

    // Пустой список сессий файла не вызывает dropUser и clearFileSessions.
    sessions.sessionsOfFile.mockResolvedValueOnce([]);
    commands.dropUser.mockClear();
    await handler.handle({
      type: FILE_EVENTS.PURGED,
      payload: { fileIds: ['file-empty'] },
    } as never);
    expect(commands.dropUser).not.toHaveBeenCalled();
    expect(sessions.clearFileSessions).not.toHaveBeenCalled();
  });

  it('обрабатывает ROSTER_SYNCED, CONVERSATION_DELETED, TASK.ASSIGNED, LETTER_DELETED и LETTER_UPDATED(confidential)', async () => {
    const { handler, sessions, commands } = make(
      ['doc-x'],
      [{ userId: 'u-f', documentKey: 'file-l.v1' }],
    );
    await handler.handle({
      type: PROJECT_EVENTS.ROSTER_SYNCED,
      payload: { changedUserIds: ['u-1', 'u-1', 'u-2'] },
    } as never);
    await handler.handle({
      type: CHAT_EVENTS.CONVERSATION_DELETED,
      payload: { memberIds: ['u-3', 'u-3'] },
    } as never);
    await handler.handle({
      type: TASK_EVENTS.ASSIGNED,
      payload: { previousAssigneeId: 'u-4' },
    } as never);
    await handler.handle({
      type: TASK_EVENTS.ASSIGNED,
      payload: { previousAssigneeId: null },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(4);
    expect(sessions.clear).toHaveBeenCalledTimes(4);

    commands.dropUser.mockClear();
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_DELETED,
      payload: { fileIds: ['file-l'] },
    } as never);
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      payload: { confidential: true, fileIds: ['file-l'] },
    } as never);
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      payload: { changes: [{ field: 'confidential', to: true }], fileIds: ['file-l'] },
    } as never);
    // Продьюсеры писем часто сериализуют `to` строкой `'true'` — обязано срабатывать.
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      payload: {
        changes: [{ field: 'confidential', from: 'false', to: 'true' }],
        fileIds: ['file-l'],
      },
    } as never);
    // Обычный PATCH уже конфиденциального письма (без confidential в changes) сессии не трогает.
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      payload: {
        confidential: true,
        changes: [{ field: 'subject', to: 'X' }],
        fileIds: ['file-l'],
      },
    } as never);
    await handler.handle({
      type: CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      payload: { confidential: false, fileIds: ['file-l'] },
    } as never);
    expect(commands.dropUser).toHaveBeenCalledTimes(4);
    expect(sessions.clearFileSessions).toHaveBeenCalledTimes(4);
  });
});
