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

  it('прерывает прогоны при ROLE_ACCESS_CHANGED в порядке continuation → runner и отменяет proposed-карточки у потерявших assistant.use', async () => {
    const order: string[] = [];
    const runner = {
      cancelByUser: vi.fn((uid: string) => {
        order.push(`runner:${uid}`);
      }),
    };
    const continuation = {
      cancelByUser: vi.fn(async (uid: string) => {
        order.push(`continuation:${uid}`);
      }),
    };
    const roles = {
      effectivePermissions: vi.fn(async (uid: string) =>
        uid === 'u-keep' ? [Permission.ASSISTANT_USE] : [],
      ),
    };
    const repo = { cancelProposedActionsByUser: vi.fn(async () => 1) };
    const handler = new AssistantAccessRevokedHandler(
      runner as never,
      continuation as never,
      roles as never,
      repo as never,
    );

    await handler.handle({
      id: 'e2',
      type: DIRECTORY_EVENTS.ROLE_ACCESS_CHANGED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { roleId: 'r1', reason: 'permissions', userIds: ['u-keep', 'u-revoked'] },
    });

    expect(order).toEqual([
      'continuation:u-keep',
      'runner:u-keep',
      'continuation:u-revoked',
      'runner:u-revoked',
    ]);
    expect(roles.effectivePermissions).toHaveBeenCalledWith('u-keep', undefined, { fresh: true });
    expect(roles.effectivePermissions).toHaveBeenCalledWith('u-revoked', undefined, {
      fresh: true,
    });
    expect(repo.cancelProposedActionsByUser).toHaveBeenCalledTimes(1);
    expect(repo.cancelProposedActionsByUser).toHaveBeenCalledWith('u-revoked');
  });

  it('прерывает прогоны при USER_EMAIL_CHANGED только если revokeSessions=true (#2043)', async () => {
    const runner = { cancelByUser: vi.fn() };
    const continuation = { cancelByUser: vi.fn(async () => undefined) };
    const roles = { effectivePermissions: vi.fn() };
    const repo = { cancelProposedActionsByUser: vi.fn(async () => 1) };
    const handler = new AssistantAccessRevokedHandler(
      runner as never,
      continuation as never,
      roles as never,
      repo as never,
    );

    await handler.handle({
      id: 'e3',
      type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { userId: 'u-inv', revokeSessions: false },
    });
    expect(runner.cancelByUser).not.toHaveBeenCalled();

    await handler.handle({
      id: 'e4',
      type: DIRECTORY_EVENTS.USER_EMAIL_CHANGED,
      actorId: 'admin',
      createdAt: new Date().toISOString(),
      payload: { userId: 'u-act', revokeSessions: true },
    });
    expect(continuation.cancelByUser).toHaveBeenCalledWith('u-act');
    expect(runner.cancelByUser).toHaveBeenCalledWith('u-act');
    expect(repo.cancelProposedActionsByUser).toHaveBeenCalledWith('u-act');
  });
});
