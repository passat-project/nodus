import { describe, expect, it } from 'vitest';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { firstValueFrom, Observable } from 'rxjs';

import { CLIENT_TAB_ID_HEADER, ClientTabContext, parseClientTabId } from './client-tab-context.js';
import { ClientTabInterceptor } from '../interceptors/client-tab.interceptor.js';

/** Создаёт минимальный HTTP ExecutionContext с указанным заголовком вкладки. */
function makeHttpContext(headerValue?: string | string[]): ExecutionContext {
  const headers: Record<string, string | string[] | undefined> = {};
  if (headerValue !== undefined) {
    headers[CLIENT_TAB_ID_HEADER] = headerValue;
  }
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({ headers }),
    }),
  } as unknown as ExecutionContext;
}

describe('ClientTabContext и ClientTabInterceptor (#1967)', () => {
  it('parseClientTabId принимает валидный идентификатор и отбрасывает мусор', () => {
    expect(parseClientTabId('tab-12345678')).toBe('tab-12345678');
    expect(parseClientTabId('550e8400-e29b-41d4-a716-446655440000')).toBe(
      '550e8400-e29b-41d4-a716-446655440000',
    );
    expect(parseClientTabId('short')).toBeUndefined();
    expect(parseClientTabId('a'.repeat(65))).toBeUndefined();
    expect(parseClientTabId('bad value with spaces')).toBeUndefined();
    expect(parseClientTabId(123)).toBeUndefined();
  });

  it('ClientTabInterceptor сохраняет tabId в AsyncLocalStorage на всё время асинхронного хендлера', async () => {
    const interceptor = new ClientTabInterceptor();
    const tabId = '550e8400-e29b-41d4-a716-446655440000';
    const next: CallHandler = {
      handle: () =>
        new Observable<string | undefined>((subscriber) => {
          void Promise.resolve().then(() => {
            subscriber.next(ClientTabContext.current());
            subscriber.complete();
          });
        }),
    };

    const observed = await firstValueFrom(interceptor.intercept(makeHttpContext(tabId), next));
    expect(observed).toBe(tabId);
    expect(ClientTabContext.current()).toBeUndefined();
  });

  it('ClientTabInterceptor игнорирует невалидный заголовок', async () => {
    const interceptor = new ClientTabInterceptor();
    const next: CallHandler = {
      handle: () =>
        new Observable<string | undefined>((subscriber) => {
          subscriber.next(ClientTabContext.current());
          subscriber.complete();
        }),
    };

    const observed = await firstValueFrom(
      interceptor.intercept(makeHttpContext('bad!header!'), next),
    );
    expect(observed).toBeUndefined();
  });
});
