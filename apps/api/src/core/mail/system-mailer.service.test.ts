import { describe, expect, it, vi } from 'vitest';

import { CoreMailConfig } from './core-mail.config.js';
import { SystemMailerService } from './system-mailer.service.js';

function makeLogger() {
  return {
    setContext: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

describe('SystemMailerService (#991)', () => {
  const sampleMessage = {
    kind: 'invite' as const,
    to: 'ivanov@passatproekt.by',
    subject: 'Приглашение',
    text: 'Ссылка: https://nodus.passatproekt.by/invite/SUPER_SECRET_TOKEN_123456',
    html: '<p>https://nodus.passatproekt.by/invite/SUPER_SECRET_TOKEN_123456</p>',
  };

  it('возвращает not_configured, если системная почта не настроена', async () => {
    const config = new CoreMailConfig({ NODE_ENV: 'production' });
    const factory = { createTransport: vi.fn() };
    const mailer = new SystemMailerService(config, factory as never, makeLogger() as never);

    expect(mailer.isAvailable()).toBe(false);
    expect(await mailer.send(sampleMessage)).toEqual({ status: 'not_configured' });
    expect(factory.createTransport).not.toHaveBeenCalled();
  });

  it('в stub-режиме не выходит в сеть и не логирует токен/URL/тело письма', async () => {
    const config = new CoreMailConfig({ NODE_ENV: 'test', SYSTEM_MAIL_MODE: 'stub' });
    const factory = { createTransport: vi.fn() };
    const logger = makeLogger();
    const mailer = new SystemMailerService(config, factory as never, logger as never);

    expect(await mailer.send(sampleMessage)).toEqual({ status: 'stub' });
    expect(factory.createTransport).not.toHaveBeenCalled();
    const serialized = JSON.stringify(logger.warn.mock.calls);
    expect(serialized).not.toContain('SUPER_SECRET_TOKEN_123456');
    expect(serialized).toContain('passatproekt.by');
  });

  it('отправляет письмо через SMTP-транспорт с MAIL_TEST_REDIRECT в dev и возвращает sent', async () => {
    const sendMail = vi.fn(async () => ({
      messageId: '<m1@nodus>',
      accepted: ['qa@passatproekt.by'],
      rejected: [],
    }));
    const close = vi.fn();
    const factory = { createTransport: vi.fn(() => ({ sendMail, close })) };
    const config = new CoreMailConfig({
      NODE_ENV: 'development',
      APP_PUBLIC_URL: 'http://localhost:4173',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret-smtp-password',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
      SYSTEM_MAIL_FROM_NAME: 'Nodus Портал',
      SYSTEM_MAIL_REPLY_TO: 'it@passatproekt.by',
      MAIL_TEST_REDIRECT: 'qa@passatproekt.by',
    });
    const mailer = new SystemMailerService(config, factory as never, makeLogger() as never);

    expect(await mailer.send(sampleMessage)).toEqual({ status: 'sent' });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'Nodus Портал', address: 'robot@passatproekt.by' },
        replyTo: 'it@passatproekt.by',
        to: ['qa@passatproekt.by'],
        subject: '[TEST → ivanov@passatproekt.by] Приглашение',
      }),
    );
    mailer.onModuleDestroy();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('при ошибке авторизации SMTP возвращает failed(smtp_auth_failed) без утечки пароля и токена в логи', async () => {
    const sendMail = vi.fn(async () => {
      throw Object.assign(
        new Error('535 Auth failed for secret-smtp-password and SUPER_SECRET_TOKEN_123456'),
        { code: 'EAUTH', responseCode: 535 },
      );
    });
    const factory = { createTransport: vi.fn(() => ({ sendMail, close: vi.fn() })) };
    const logger = makeLogger();
    const config = new CoreMailConfig({
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret-smtp-password',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    });
    const mailer = new SystemMailerService(config, factory as never, logger as never);

    expect(await mailer.send(sampleMessage)).toEqual({
      status: 'failed',
      reasonCode: 'smtp_auth_failed',
    });
    const serialized = JSON.stringify(logger.error.mock.calls);
    expect(serialized).not.toContain('secret-smtp-password');
    expect(serialized).not.toContain('SUPER_SECRET_TOKEN_123456');
  });

  it('обрывает зависшую отправку по общему таймауту и возвращает failed(timeout)', async () => {
    const sendMail = vi.fn(() => new Promise(() => undefined));
    const factory = { createTransport: vi.fn(() => ({ sendMail, close: vi.fn() })) };
    const config = new CoreMailConfig({
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    });
    const mailer = new SystemMailerService(config, factory as never, makeLogger() as never, 30);

    expect(await mailer.send(sampleMessage)).toEqual({ status: 'failed', reasonCode: 'timeout' });
  });

  it('ограничивает параллельные SMTP-отправки семафором (не более 5 одновременно)', async () => {
    let active = 0;
    let peak = 0;
    const resolvers: (() => void)[] = [];
    const sendMail = vi.fn(
      () =>
        new Promise((resolve) => {
          active += 1;
          peak = Math.max(peak, active);
          resolvers.push(() => {
            active -= 1;
            resolve({ messageId: '<m>', accepted: [sampleMessage.to], rejected: [] });
          });
        }),
    );
    const factory = { createTransport: vi.fn(() => ({ sendMail, close: vi.fn() })) };
    const config = new CoreMailConfig({
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    });
    const mailer = new SystemMailerService(config, factory as never, makeLogger() as never, 1_000);

    const calls = Array.from({ length: 7 }, () => mailer.send(sampleMessage));
    await Promise.resolve();
    expect(peak).toBe(5);
    expect(sendMail).toHaveBeenCalledTimes(5);

    for (let i = 0; i < 7; i++) {
      await vi.waitFor(() => expect(resolvers.length).toBeGreaterThan(0));
      resolvers.shift()?.();
    }
    const results = await Promise.all(calls);
    expect(results).toHaveLength(7);
    expect(results.every((r) => r.status === 'sent')).toBe(true);
    expect(peak).toBe(5);
  });

  it('не освобождает слот семафора по withTimeout до фактического завершения сокета sendMail', async () => {
    const resolvers: (() => void)[] = [];
    const sendMail = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvers.push(() =>
            resolve({ messageId: '<m>', accepted: [sampleMessage.to], rejected: [] }),
          );
        }),
    );
    const factory = { createTransport: vi.fn(() => ({ sendMail, close: vi.fn() })) };
    const config = new CoreMailConfig({
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    });
    const mailer = new SystemMailerService(config, factory as never, makeLogger() as never, 40);

    // Занимаем все 5 слотов зависшими сокетами и дожидаемся их таймаута.
    const timedOut = await Promise.all(Array.from({ length: 6 }, () => mailer.send(sampleMessage)));
    expect(timedOut.every((r) => r.status === 'failed' && r.reasonCode === 'timeout')).toBe(true);
    // 6-е соединение НЕ открыто, пока первые 5 сокетов ещё висят.
    expect(sendMail).toHaveBeenCalledTimes(5);

    // После фактического завершения зависших сокетов слоты освобождаются и новая отправка проходит.
    for (const finish of resolvers) finish();
    await Promise.resolve();
    sendMail.mockResolvedValueOnce({
      messageId: '<ok>',
      accepted: [sampleMessage.to],
      rejected: [],
    });
    expect(await mailer.send(sampleMessage)).toEqual({ status: 'sent' });
  });
});
