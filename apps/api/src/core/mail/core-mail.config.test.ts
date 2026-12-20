import { describe, expect, it } from 'vitest';

import { CoreMailConfig, parsePublicUrl, unquoteEnvValue } from './core-mail.config.js';

describe('CoreMailConfig (#991)', () => {
  it('снимает парные кавычки dotenv-семантики (пароли с $ и #)', () => {
    expect(unquoteEnvValue("'p$ss#word'")).toBe('p$ss#word');
    expect(unquoteEnvValue('"secret"')).toBe('secret');
    expect(unquoteEnvValue('  plain  ')).toBe('plain');
    expect(unquoteEnvValue(undefined)).toBeUndefined();
  });

  it('валидирует APP_PUBLIC_URL: в prod строго https, убирает хвостовые слэши и режет javascript:', () => {
    expect(parsePublicUrl('https://nodus.passatproekt.by///', true)).toBe(
      'https://nodus.passatproekt.by',
    );
    expect(parsePublicUrl('http://nodus.passatproekt.by', true)).toBeNull();
    expect(parsePublicUrl('http://localhost:4173/', false)).toBe('http://localhost:4173');
    expect(parsePublicUrl('javascript:alert(1)', false)).toBeNull();
    expect(parsePublicUrl('not-a-url', false)).toBeNull();
  });

  it('не готов при пустых SYSTEM_MAIL_* и независим от ящика корреспонденции', () => {
    const cfg = new CoreMailConfig({
      NODE_ENV: 'production',
      MAIL_SMTP_HOST: 'smtp.correspondence.by',
      MAIL_SMTP_USER: 'office@by',
      MAIL_SMTP_PASSWORD: 'secret',
      MAIL_FROM_ADDRESS: 'office@by',
    });
    expect(cfg.isSystemAvailable).toBe(false);
    expect(cfg.systemSmtp).toBeNull();
  });

  it('включает useSafeStub в dev/test без MAIL_TEST_REDIRECT и MAIL_SMTP_ALLOW_REAL', () => {
    const base = {
      NODE_ENV: 'development',
      APP_PUBLIC_URL: 'http://localhost:5173',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    };
    const safe = new CoreMailConfig(base);
    expect(safe.isSystemAvailable).toBe(true);
    expect(safe.useSafeStub).toBe(true);

    const redirected = new CoreMailConfig({ ...base, MAIL_TEST_REDIRECT: 'qa@passatproekt.by' });
    expect(redirected.useSafeStub).toBe(false);
    expect(redirected.testRedirectTo).toBe('qa@passatproekt.by');

    const prod = new CoreMailConfig({
      ...base,
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
    });
    expect(prod.isSystemAvailable).toBe(true);
    expect(prod.useSafeStub).toBe(false);
    expect(prod.systemSmtp?.requireTls).toBe(true);

    const optOut = new CoreMailConfig({ ...base, SYSTEM_MAIL_REQUIRE_TLS: 'false' });
    expect(optOut.systemSmtp?.requireTls).toBe(false);
  });

  it('разрешает stub-режим в dev/test, но запрещает его в production и отвязывает от MAIL_SMTP_MODE (W17-19)', () => {
    const devStub = new CoreMailConfig({ NODE_ENV: 'test', SYSTEM_MAIL_MODE: 'stub' });
    expect(devStub.isSystemAvailable).toBe(true);
    expect(devStub.appPublicUrl).toBe('http://localhost:5173');
    expect(devStub.useSafeStub).toBe(true);

    // MAIL_SMTP_MODE=stub корреспонденции больше НЕ переводит системную почту в stub.
    const independent = new CoreMailConfig({
      NODE_ENV: 'development',
      APP_PUBLIC_URL: 'http://localhost:5173',
      MAIL_SMTP_MODE: 'stub',
      MAIL_SMTP_ALLOW_REAL: 'true',
      SYSTEM_MAIL_SMTP_HOST: 'smtp.passatproekt.by',
      SYSTEM_MAIL_SMTP_USER: 'robot@passatproekt.by',
      SYSTEM_MAIL_SMTP_PASSWORD: 'secret',
      SYSTEM_MAIL_FROM_ADDRESS: 'robot@passatproekt.by',
    });
    expect(independent.systemStub).toBe(false);
    expect(independent.useSafeStub).toBe(false);

    // В production SYSTEM_MAIL_MODE=stub игнорируется (fail-closed).
    const prodStub = new CoreMailConfig({
      NODE_ENV: 'production',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_MODE: 'stub',
    });
    expect(prodStub.systemStub).toBe(false);
    expect(prodStub.isSystemAvailable).toBe(false);
    expect(prodStub.useSafeStub).toBe(false);
  });
});
