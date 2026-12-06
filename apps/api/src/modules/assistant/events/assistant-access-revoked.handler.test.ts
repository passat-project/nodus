import { describe, expect, it, vi } from 'vitest';
import { DIRECTORY_EVENTS, Permission } from '@nodus/contracts';

import { AssistantAccessRevokedHandler } from './assistant-access-revoked.handler.js';

/** Unit-тесты немедленной остановки ИИ-ассистента при деактивации и отзыве прав (SEC-16). */
describe('AssistantAccessRevokedHandler (SEC-16)', () => {
  it('прерывает активные прогоны и pendingResumes при деактивации сотрудника', async () => {
    const runner = { cancelByUser: vi.fn() };
    const continuation = { cancelByUser: vi.fn(async () => undefined) };
    const roles = { effectivePermissions: vi.fn() };
    const handler = new AssistantAccessRevokedHandler(
      runner as never,
      continuation as never,
      roles as never,
    );

    await handler.handle({
      id: 'e1',
      type: DIRECTORY_EVENTS.USER_DEACTIVATED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { userId: 'u-fired' },
    });

    expect(runner.cancelByUser).toHaveBeenCalledWith('u-fired');
    expect(continuation.cancelByUser).toHaveBeenCalledWith('u-fired');
  });

  it('прерывает прогоны при ROLE_ACCESS_CHANGED только у тех, кто лишился assistant.use', async () => {
    const runner = { cancelByUser: vi.fn() };
    const continuation = { cancelByUser: vi.fn(async () => undefined) };
    const roles = {
      effectivePermissions: vi.fn(async (uid: string) =>
        uid === 'u-keep' ? [Permission.ASSISTANT_USE] : [],
      ),
    };
    const handler = new AssistantAccessRevokedHandler(
      runner as never,
      continuation as never,
      roles as never,
    );

    await handler.handle({
      id: 'e2',
      type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { roleId: 'r1', reason: 'permissions', userIds: ['u-keep', 'u-revoked'] },
    });

    expect(runner.cancelByUser).toHaveBeenCalledTimes(1);
    expect(runner.cancelByUser).toHaveBeenCalledWith('u-revoked');
    expect(continuation.cancelByUser).toHaveBeenCalledWith('u-revoked');
  });
});
