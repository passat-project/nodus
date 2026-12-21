import { describe, expect, it } from 'vitest';

import { maskTokenPath } from './mask-token-path.js';

/** Одноразовые токены приглашения/сброса не должны попадать в логи/аудит. */
describe('maskTokenPath (#101)', () => {
  it('маскирует сегмент после /invitations/ и /password-resets/', () => {
    expect(maskTokenPath('/api/v1/invitations/abc123')).toBe('/api/v1/invitations/[redacted]');
    expect(maskTokenPath('/api/v1/invitations/abc123/accept')).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
    expect(maskTokenPath('/api/v1/password-resets/def456/accept')).toBe(
      '/api/v1/password-resets/[redacted]/accept',
    );
  });

  it('не маскирует статический маршрут /password-resets/request, но маскирует токены вида request123 (#1486)', () => {
    expect(maskTokenPath('/api/v1/password-resets/request')).toBe(
      '/api/v1/password-resets/request',
    );
    expect(maskTokenPath('/api/v1/password-resets/request123')).toBe(
      '/api/v1/password-resets/[redacted]',
    );
  });

  it('не трогает обычные пути и SPA-страницы', () => {
    expect(maskTokenPath('/api/v1/directory/invitations')).toBe('/api/v1/directory/invitations');
    expect(maskTokenPath('/api/v1/directory/users/abc/password-reset')).toBe(
      '/api/v1/directory/users/abc/password-reset',
    );
    expect(maskTokenPath('/employees')).toBe('/employees');
  });

  it('идемпотентна: повторная маскировка ничего не меняет', () => {
    const once = maskTokenPath('/api/v1/invitations/abc123');
    expect(maskTokenPath(once)).toBe(once);
  });

  it('маскирует токены при верхнем регистре и повторяющихся слэшах (W17-27)', () => {
    expect(maskTokenPath('/api/v1/INVITATIONS/secret-tok')).toBe('/api/v1/INVITATIONS/[redacted]');
    expect(maskTokenPath('//api/v1//invitations/secret-tok/accept')).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
    expect(maskTokenPath('//api/v1/PASSWORD-RESETS/reset-tok?foo=1')).toBe(
      '/api/v1/PASSWORD-RESETS/[redacted]?foo=1',
    );
    expect(maskTokenPath('/api/v1/PASSWORD-RESETS/REQUEST')).toBe(
      '/api/v1/PASSWORD-RESETS/REQUEST',
    );
  });

  it('маскирует токены при percent-encoding, битом %GG в соседнем сегменте и absolute-form (W1-10)', () => {
    expect(maskTokenPath('/api/v1/%69nvitations/secret-tok/accept')).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
    expect(maskTokenPath('/api/v1/%70assword-resets/reset-tok/accept')).toBe(
      '/api/v1/password-resets/[redacted]/accept',
    );
    expect(maskTokenPath('/api/v1/%69nvitations/secret%GGtok/accept')).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
    expect(maskTokenPath('http://nodus.local/api/v1/%69nvitations/raw-secret/accept')).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
  });
});
