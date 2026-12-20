import { describe, expect, it } from 'vitest';

import { isHttpsUrl, isHttpUrl, parseBooleanEnv, unquoteRaw } from './env-helpers.js';
import { validateEnv } from './env.schema.js';

const VALID = {
  DATABASE_URL: 'postgresql://u:p@localhost:5432/nodus',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'env-test-secret-key-min-32-chars-long',
  STORAGE_ACCESS_KEY: 'nodus-api',
  STORAGE_SECRET_KEY: 'storage-secret-min-8',
  STORAGE_URL_SECRET: 'storage-url-secret-min-32-chars-xx',
};

describe('env-helpers и production-инварианты (W17-17..W17-19)', () => {
  it('parseBooleanEnv синхронен с z.stringbool() для всех истинных/ложных значений', () => {
    for (const truthy of ['1', 'true', 'TRUE', 'yes', 'on', 'y', 'enabled']) {
      expect(parseBooleanEnv(truthy, false)).toBe(true);
    }
    for (const falsy of ['0', 'false', 'FALSE', 'no', 'off', 'n', 'disabled']) {
      expect(parseBooleanEnv(falsy, true)).toBe(false);
    }
    expect(parseBooleanEnv('', true)).toBe(true);
    expect(parseBooleanEnv('   ', false)).toBe(false);
    expect(parseBooleanEnv(undefined, true)).toBe(true);
    expect(parseBooleanEnv('unknown-bool', true)).toBe(true);
    expect(unquoteRaw('"quoted"')).toBe('quoted');
    expect(unquoteRaw("'single'")).toBe('single');
    expect(isHttpsUrl('not-a-url')).toBe(false);
    expect(isHttpUrl('not-a-url')).toBe(false);
  });

  it('в production запрещает COOKIE_SECURE=false, stub-почту, http APP_PUBLIC_URL и внешнее отключение STARTTLS', () => {
    expect(() => validateEnv({ ...VALID, NODE_ENV: 'production', COOKIE_SECURE: 'false' })).toThrow(
      /COOKIE_SECURE/,
    );
    expect(() =>
      validateEnv({ ...VALID, NODE_ENV: 'production', SYSTEM_MAIL_MODE: 'stub' }),
    ).toThrow(/SYSTEM_MAIL_MODE/);
    expect(() => validateEnv({ ...VALID, NODE_ENV: 'production', MAIL_SMTP_MODE: 'stub' })).toThrow(
      /MAIL_SMTP_MODE/,
    );
    expect(() =>
      validateEnv({ ...VALID, NODE_ENV: 'production', APP_PUBLIC_URL: 'http://nodus.by' }),
    ).toThrow(/APP_PUBLIC_URL/);
    expect(() =>
      validateEnv({
        ...VALID,
        NODE_ENV: 'production',
        SYSTEM_MAIL_SMTP_HOST: 'smtp.corp.by',
        SYSTEM_MAIL_REQUIRE_TLS: 'false',
      }),
    ).toThrow(/SYSTEM_MAIL_REQUIRE_TLS/);
    expect(() =>
      validateEnv({
        ...VALID,
        NODE_ENV: 'production',
        MAIL_SMTP_HOST: 'smtp.corp.by',
        MAIL_SMTP_REQUIRE_TLS: 'false',
      }),
    ).toThrow(/MAIL_SMTP_REQUIRE_TLS/);
    expect(() =>
      validateEnv({
        ...VALID,
        NODE_ENV: 'production',
        SYSTEM_MAIL_SMTP_PASSWORD: 'замените-на-пароль-почты',
      }),
    ).toThrow(/SYSTEM_MAIL_SMTP_PASSWORD/);
  });

  it('в production принимает COOKIE_SECURE=1, https APP_PUBLIC_URL, postgres:// и локальный SMTP-релей', () => {
    const ok = validateEnv({
      ...VALID,
      NODE_ENV: 'production',
      COOKIE_SECURE: '1',
      OPENAPI_ENABLED: 'false',
      APP_PUBLIC_URL: 'https://nodus.passatproekt.by',
      SYSTEM_MAIL_SMTP_HOST: '127.0.0.1',
      SYSTEM_MAIL_REQUIRE_TLS: 'false',
      MAIL_SMTP_HOST: 'localhost',
      MAIL_SMTP_REQUIRE_TLS: 'false',
      DATABASE_URL: 'postgres://u:p@localhost:5432/nodus',
    });
    expect(ok.COOKIE_SECURE).toBe(true);
    expect(ok.OPENAPI_ENABLED).toBe(false);
    expect(ok.APP_PUBLIC_URL).toBe('https://nodus.passatproekt.by');
  });
});
