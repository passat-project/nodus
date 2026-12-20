import { describe, expect, it } from 'vitest';

import { getAuthConfig } from './auth.config.js';

describe('getAuthConfig — согласованность булева COOKIE_SECURE (W17-17)', () => {
  const jwtSecret = 'env-test-secret-key-min-32-chars-long';

  it('принимает 1/yes/TRUE/on как true и не отключает Secure в production', () => {
    for (const value of ['1', 'true', 'TRUE', 'yes', 'on', 'enabled']) {
      expect(
        getAuthConfig({ NODE_ENV: 'production', JWT_SECRET: jwtSecret, COOKIE_SECURE: value })
          .cookieSecure,
        `COOKIE_SECURE=${value}`,
      ).toBe(true);
    }
    expect(
      getAuthConfig({ NODE_ENV: 'production', JWT_SECRET: jwtSecret, COOKIE_SECURE: '' })
        .cookieSecure,
    ).toBe(true);
    expect(
      getAuthConfig({ NODE_ENV: 'development', JWT_SECRET: jwtSecret, COOKIE_SECURE: '0' })
        .cookieSecure,
    ).toBe(false);
  });
});
