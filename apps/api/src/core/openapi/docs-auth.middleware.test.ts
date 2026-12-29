import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission } from '@nodus/contracts';

import { DomainException } from '../errors/domain-exception.js';
import {
  createDocsAuthHook,
  isDocsRequest,
  normalizeRequestPath,
  type DocsAuthHookOptions,
  type DocsAuthPayload,
} from './docs-auth.middleware.js';

function harness(url: string, authorization?: string, routeUrl?: string) {
  const request = {
    url,
    id: 'trace-1',
    headers: authorization ? { authorization } : {},
    ...(routeUrl ? { routeOptions: { url: routeUrl } } : {}),
  };
  let statusCode = 200;
  let body: unknown;
  const reply = {
    code: vi.fn((code: number) => {
      statusCode = code;
      return reply;
    }),
    send: vi.fn(async (payload: unknown) => {
      body = payload;
    }),
  };
  return {
    request,
    reply,
    getStatus: () => statusCode,
    getBody: () => body as { code: string; message: string; traceId: string } | undefined,
  };
}

async function run(
  url: string,
  authorization: string | undefined,
  verifyResult: 'ok' | 'fail' | DocsAuthPayload,
  options?: DocsAuthHookOptions,
  routeUrl?: string,
) {
  const verifyAccessToken = vi.fn();
  if (verifyResult === 'fail') {
    verifyAccessToken.mockRejectedValue(new Error('expired'));
  } else if (verifyResult === 'ok') {
    verifyAccessToken.mockResolvedValue({ sub: 'user-1', permissions: [] });
  } else {
    verifyAccessToken.mockResolvedValue(verifyResult);
  }
  const hook = createDocsAuthHook(verifyAccessToken, options);
  const h = harness(url, authorization, routeUrl);
  await hook(h.request, h.reply);
  return { verifyAccessToken, ...h };
}

describe('createDocsAuthHook (W17-14)', () => {
  it('маршруты вне /api/docs пропускает без проверки токена', async () => {
    const { verifyAccessToken, reply } = await run('/api/v1/auth/login', undefined, 'ok');
    expect(verifyAccessToken).not.toHaveBeenCalled();
    expect(reply.send).not.toHaveBeenCalled();
  });

  it('без токена — 401 единого формата', async () => {
    const { getStatus, getBody } = await run('/api/docs', undefined, 'ok');
    expect(getStatus()).toBe(401);
    expect(getBody()).toEqual({
      code: ErrorCode.UNAUTHENTICATED,
      message: 'Authentication required',
      traceId: 'trace-1',
    });
  });

  it('не-Bearer-схема и невалидный/отозванный токен — 401', async () => {
    expect((await run('/api/docs', 'Basic dXNlcjpwYXNz', 'ok')).getStatus()).toBe(401);
    expect((await run('/api/docs', 'Bearer bad-token', 'fail')).getStatus()).toBe(401);
  });

  it('валидный токен — запрос проходит, в verifyAccessToken передаётся request (#2018)', async () => {
    const { verifyAccessToken, reply, request } = await run('/api/docs', 'Bearer good-token', 'ok');
    expect(verifyAccessToken).toHaveBeenCalledWith('good-token', request);
    expect(reply.send).not.toHaveBeenCalled();
  });

  it('просроченный или отозванный режим администратора → 401 AUTH_ADMIN_MODE_EXPIRED (#2018)', async () => {
    const verifyAccessToken = vi
      .fn()
      .mockRejectedValue(
        new DomainException(ErrorCode.AUTH_ADMIN_MODE_EXPIRED, 'Admin mode expired'),
      );
    const hook = createDocsAuthHook(verifyAccessToken, { requireAdmin: true });
    const h = harness('/api/docs-json', 'Bearer adm-token');
    await hook(h.request, h.reply);
    expect(h.getStatus()).toBe(401);
    expect(h.getBody()?.code).toBe(ErrorCode.AUTH_ADMIN_MODE_EXPIRED);
  });

  it('в режиме requireAdmin (prod) отклоняет не-админа с 403 и пропускает CORE_ADMIN', async () => {
    const forbidden = await run(
      '/api/docs-json',
      'Bearer user-token',
      { sub: 'u-1', permissions: [Permission.TASK_CREATE] },
      { requireAdmin: true },
    );
    expect(forbidden.getStatus()).toBe(403);
    expect(forbidden.getBody()?.code).toBe(ErrorCode.FORBIDDEN);

    const allowed = await run(
      '/api/docs-json',
      'Bearer admin-token',
      { sub: 'u-admin', permissions: [Permission.CORE_ADMIN] },
      { requireAdmin: true },
    );
    expect(allowed.reply.send).not.toHaveBeenCalled();
  });

  it('закрывает все формы обхода URL: percent-encoding, fragment #%, absolute-form и routeOptions', async () => {
    for (const url of [
      '/api/%64ocs',
      '/api/%64ocs-json',
      '/api/%64ocs-json#%',
      '/api/d%6Fcs-yaml?x=%2F#frag',
      'http://nodus.internal/api/docs-json',
      'https://nodus.internal/api/%64ocs-yaml#%',
      '//api/docs',
    ]) {
      const { getStatus } = await run(url, undefined, 'ok');
      expect(getStatus(), `для ${url}`).toBe(401);
    }

    // При сматченном routeOptions.url — закрывается даже если сырой req.url нестандартный.
    const byRoute = await run('/unexpected', undefined, 'ok', undefined, '/api/docs-json');
    expect(byRoute.getStatus()).toBe(401);
  });

  it('normalizeRequestPath и isDocsRequest корректно обрабатывают неканонические пути', () => {
    expect(normalizeRequestPath(undefined)).toBe('');
    expect(normalizeRequestPath('http://[invalid/api/docs')).toBe('http:/[invalid/api/docs');
    expect(normalizeRequestPath('/api/%64ocs-json#%')).toBe('/api/docs-json');
    expect(normalizeRequestPath('http://host/api/docs-json?a=1')).toBe('/api/docs-json');
    expect(isDocsRequest({ url: '/api/v1/health/%zz' })).toBe(false);
  });
});
