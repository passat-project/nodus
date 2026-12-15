import { describe, expect, it, vi, beforeEach } from 'vitest';
import { DIRECTORY_EVENTS, ErrorCode } from '@nodus/contracts';

import {
  PasswordResetRequestService,
  SELF_RESET_TTL_MS,
} from './password-reset-request.service.js';

describe('PasswordResetRequestService (#1486)', () => {
  const invitations = {
    findUserByEmail: vi.fn(),
    lockUser: vi.fn(),
    revokeActive: vi.fn(),
    createToken: vi.fn(),
  };
  const passwords = { generateSecureToken: vi.fn(() => 'raw-self-reset-token-secret-123456') };
  const tx = { run: vi.fn(async (fn: (c: unknown) => unknown) => fn({})) };
  const eventBus = { emit: vi.fn() };
  const audit = { append: vi.fn() };
  const throttle = {
    consumeIp: vi.fn(async () => true),
    consumeEmail: vi.fn(async () => true),
  };
  const systemMailer = {
    isAvailable: vi.fn(() => true),
    publicUrl: vi.fn(() => 'https://nodus.passatproekt.by'),
    send: vi.fn(async () => ({ status: 'sent' as const })),
  };
  const logger = { setContext: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const META = { ip: '10.0.0.10', userAgent: 'Chrome/130' };

  let service: PasswordResetRequestService;

  beforeEach(() => {
    vi.clearAllMocks();
    tx.run.mockImplementation(async (fn: (c: unknown) => unknown) => fn({}));
    throttle.consumeIp.mockResolvedValue(true);
    throttle.consumeEmail.mockResolvedValue(true);
    systemMailer.isAvailable.mockReturnValue(true);
    systemMailer.publicUrl.mockReturnValue('https://nodus.passatproekt.by');
    systemMailer.send.mockResolvedValue({ status: 'sent' });
    service = new PasswordResetRequestService(
      invitations as never,
      passwords as never,
      tx as never,
      eventBus as never,
      audit as never,
      throttle as never,
      systemMailer as never,
      logger as never,
      0,
    );
  });

  it('возвращает 503 MAIL_NOT_CONFIGURED, если системная почта не настроена', async () => {
    systemMailer.isAvailable.mockReturnValue(false);
    await expect(service.request({ email: 'a@b.by' }, META)).rejects.toMatchObject({
      code: ErrorCode.MAIL_NOT_CONFIGURED,
    });
    expect(throttle.consumeIp).not.toHaveBeenCalled();
  });

  it('возвращает 429 RATE_LIMITED при превышении IP-лимита', async () => {
    throttle.consumeIp.mockResolvedValueOnce(false);
    await expect(service.request({ email: 'a@b.by' }, META)).rejects.toMatchObject({
      code: ErrorCode.RATE_LIMITED,
    });
    expect(invitations.findUserByEmail).not.toHaveBeenCalled();
  });

  it('для активного сотрудника выпускает 1-часовой токен (createdBy=null), пишет аудит, эмитит USER_PASSWORD_RESET_REQUESTED и шлёт письмо в фоне', async () => {
    invitations.findUserByEmail.mockResolvedValue({
      id: 'user-1',
      email: 'active@passat.by',
      displayName: 'Иванов Иван',
      status: 'active',
    });
    invitations.lockUser.mockResolvedValue({
      id: 'user-1',
      status: 'active',
      activatedAt: new Date(),
    });
    invitations.createToken.mockResolvedValue({
      id: 'tok-1',
      userId: 'user-1',
      expiresAt: new Date(Date.now() + SELF_RESET_TTL_MS),
    });

    const result = await service.request({ email: 'active@passat.by' }, META);
    expect(result).toEqual({ accepted: true });

    await service.flushPendingDeliveries();

    expect(invitations.revokeActive).toHaveBeenCalledWith('user-1', 'reset', expect.anything());
    expect(invitations.createToken).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        kind: 'reset',
        createdBy: null,
      }),
      expect.anything(),
    );
    // Событие — именно REQUESTED (не ISSUED, чтобы не разрывать активные сессии!).
    expect(eventBus.emit).toHaveBeenCalledWith(
      expect.anything(),
      DIRECTORY_EVENTS.USER_PASSWORD_RESET_REQUESTED,
      { userId: 'user-1' },
      { actorId: null, aggregateType: 'user', aggregateId: 'user-1' },
    );
    expect(audit.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: null,
        action: 'directory.user.password_reset_requested',
        entityType: 'user',
        entityId: 'user-1',
        ip: '10.0.0.10',
      }),
    );
    expect(systemMailer.send).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'self_password_reset',
        to: 'active@passat.by',
      }),
    );
    // Сырой токен НЕ попал ни в события, ни в аудит.
    expect(JSON.stringify(eventBus.emit.mock.calls)).not.toContain('raw-self-reset-token-secret');
    expect(JSON.stringify(audit.append.mock.calls)).not.toContain('raw-self-reset-token-secret');
  });

  it('возвращает нейтральный { accepted: true } без письма для несуществующего, invited, deactivated и при email-cooldown', async () => {
    for (const user of [
      null,
      { id: 'u2', email: 'inv@passat.by', displayName: 'Приглашённый', status: 'invited' as const },
      {
        id: 'u3',
        email: 'off@passat.by',
        displayName: 'Уволенный',
        status: 'deactivated' as const,
      },
    ]) {
      invitations.findUserByEmail.mockResolvedValueOnce(user);
      expect(await service.request({ email: 'someone@passat.by' }, META)).toEqual({
        accepted: true,
      });
    }

    throttle.consumeEmail.mockResolvedValueOnce(false);
    expect(await service.request({ email: 'active@passat.by' }, META)).toEqual({ accepted: true });

    await service.flushPendingDeliveries();
    expect(invitations.createToken).not.toHaveBeenCalled();
    expect(systemMailer.send).not.toHaveBeenCalled();
    expect(audit.append).not.toHaveBeenCalled();
  });

  it('выдерживает минимальное время ответа minDurationMs для защиты от timing-enumeration', async () => {
    invitations.findUserByEmail.mockResolvedValueOnce(null);
    const timedService = new PasswordResetRequestService(
      invitations as never,
      passwords as never,
      tx as never,
      eventBus as never,
      audit as never,
      throttle as never,
      systemMailer as never,
      logger as never,
      60,
    );
    const startedAt = Date.now();
    expect(await timedService.request({ email: 'missing@passat.by' }, META)).toEqual({
      accepted: true,
    });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(45);
  });
});
