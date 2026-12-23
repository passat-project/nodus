import type { IncomingMessage } from 'node:http';
import { describe, expect, it } from 'vitest';

import { requestSerializer } from './logging.module.js';

const req = (url: string) =>
  ({ method: 'GET', url, headers: {}, socket: {} }) as unknown as IncomingMessage;

describe('requestSerializer (#952, приватность поиска)', () => {
  it('вырезает query string поиска: текст запроса не попадает в access-лог', () => {
    const serialized = requestSerializer(req('/api/v1/search?q=Иванов%20увольнение&limit=10'));
    expect(serialized.url).toBe('/api/v1/search');
  });

  it('остальные запросы логируются как раньше', () => {
    expect(requestSerializer(req('/api/v1/tasks?cursor=abc')).url).toBe('/api/v1/tasks?cursor=abc');
  });

  it('поиск без query string не меняется', () => {
    expect(requestSerializer(req('/api/v1/search')).url).toBe('/api/v1/search');
  });

  it('вырезает query string для подписанных файловых URL и маскирует чувствительные query-параметры (W17-27)', () => {
    expect(
      requestSerializer(
        req(
          '/api/v1/files/00000000-0000-4000-8000-000000000001/content?exp=1790000000&sig=deadbeef',
        ),
      ).url,
    ).toBe('/api/v1/files/00000000-0000-4000-8000-000000000001/content');

    expect(
      requestSerializer(
        req('//api/v1/FILES/abc/derivative/pdf?exp=1790000000&sig=abcdef0123456789'),
      ).url,
    ).toBe('/api/v1/FILES/abc/derivative/pdf');

    expect(
      requestSerializer(req('/api/v1/tasks?cursor=abc&search=секрет&token=raw-jwt&sig=hmac')).url,
    ).toBe('/api/v1/tasks?cursor=abc&search=[redacted]&token=[redacted]&sig=[redacted]');
  });

  it('закрывает percent-encoding и absolute-form для поиска, файлов и одноразовых токенов (W1-10)', () => {
    expect(requestSerializer(req('/api/v1/%73earch?filter=secret&limit=10')).url).toBe(
      '/api/v1/search',
    );
    expect(requestSerializer(req('http://nodus.local/api/v1/search?filter=secret')).url).toBe(
      '/api/v1/search',
    );
    expect(requestSerializer(req('/api/v1/%66iles/abc/content?exp=1&sig=deadbeef&v=2')).url).toBe(
      '/api/v1/files/abc/content',
    );
    expect(requestSerializer(req('/api/v1/%69nvitations/raw-tok/accept')).url).toBe(
      '/api/v1/invitations/[redacted]/accept',
    );
  });
});
