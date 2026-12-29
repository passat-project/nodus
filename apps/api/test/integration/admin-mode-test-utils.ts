import { expect } from 'vitest';

/**
 * Включает временный «Режим администратора» для текущей сессии в интеграционных
 * тестах (#2018) и возвращает повышенный access-JWT.
 */
export async function enableAdminModeForTest(
  baseUrl: string,
  accessToken: string,
  password: string,
): Promise<string> {
  const res = await fetch(`${baseUrl}/auth/admin-mode/enable`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
    },
    body: JSON.stringify({ password }),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { accessToken: string }).accessToken;
}
